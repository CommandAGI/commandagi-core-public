/**
 * Universal Multi-Backend Character & Human Rig Adapter Registry (`character-backends.js`).
 *
 * Unifies EVERY major human/character modeling ecosystem into CommandAGI's single physical
 * human ontology (17 canonical Rapier body segments, 74-muscle OpenSim MASS actuation,
 * 6-layer biomechanical soft-tissue deformation, live ARKit-52 facial/viseme morphing,
 * and Digital Human Shaders v2):
 *
 *   1. `makehuman_cc0` — Built-in CC0-1.0 MakeHuman hm08 + MPFB2 parametric avatar (offline default)
 *   2. `charbaby`      — MIT local headless photo-to-3D engine (`directed-games/charbaby`, CC0 mpfb2_hd_v1 / vitruvian_cc0,
 *                        4K/8K SkinGen PBR, Digital Human Shaders v2, ARKit-52, Marschner/Kajiya-Kay hair)
 *   3. `mhr`           — Meta Momentum Human Rig (`facebookresearch/MHR`, Apache-2.0, 127-joint anatomical rig + pose-correctives + facial blendshapes)
 *   4. `anny`          — Naver Labs Anny (Apache-2.0, parametric full-body model over MakeHuman/MPFB2)
 *   5. `cc5`           — Reallusion Character Creator 4/5 (BYO user-exported GLB/FBX, `CC_Base_*` skeleton + Digital Human materials)
 *   6. `metahuman`     — Unreal Engine MetaHuman (BYO user-exported GLB/USD/FBX, UE5 5-spine + twist bones + RigLogic/ARKit-52)
 *   7. `vrm`           — VRM 0.x / 1.0 open avatar standard (`VRMC_vrm.humanoid.humanBones` + VRM expressions)
 *   8. `mixamo`        — Adobe Mixamo (`mixamorig:*` / standard `Hips`/`LeftUpLeg`... retargeting)
 *   9. `rigify`        — Blender Rigify (`DEF-*` / `ORG-*`), HumGen3D, and MB-Lab
 *  10. `smplx`         — SMPL / SMPL-H / SMPL-X / SKEL (BYO academic/research meshes)
 *  11. `generic_glb`   — Automatic fuzzy bone-name + height-zone spatial retargeting for any rigged humanoid GLB
 *
 * Pure ES module (no DOM, no Node-only APIs): runs identically in browser WebGL/WebGPU,
 * Cloudflare Workers, Node.js, and Python-bridged WorldSim.
 */

import {
    buildSixLayerTissueMap,
    SoftTissueBodySolver,
} from './anatomical-body.js';
import { resolveAnatomySpecFromLook } from './human-anatomy.js';
import { bodyId } from './sim-bodies.js';

/** CommandAGI's 17 canonical articulated human rigid-body segments (matches `human-avatar` & `sim-bodies.js`). */
export const CANONICAL_HUMAN_SEGMENTS = Object.freeze([
    'pelvis',
    'abdomen',
    'chest',
    'neck',
    'head',
    'upper_arm_l',
    'forearm_l',
    'hand_l',
    'upper_arm_r',
    'forearm_r',
    'hand_r',
    'thigh_l',
    'shin_l',
    'foot_l',
    'thigh_r',
    'shin_r',
    'foot_r',
]);

/** Complete declarative catalog of all supported human/character backends. */
export const CHARACTER_BACKENDS = Object.freeze({
    makehuman_cc0: {
        id: 'makehuman_cc0',
        name: 'MakeHuman CC0 / MPFB2',
        sourceUrl: 'https://github.com/makehumancommunity/makehuman',
        license: 'CC0-1.0',
        commercialSafe: true,
        redistributable: true,
        importMode: 'builtin',
        formats: ['glb'],
        supportsParametricShape: true,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Built-in zero-dependency offline CC0 default with packed PCA body/age/ethnicity macros and de Leva inertia.',
    },
    charbaby: {
        id: 'charbaby',
        name: 'charbaby (Photo-to-3D Digital Human Engine)',
        sourceUrl: 'https://github.com/directed-games/charbaby',
        license: 'MIT (code) + CC0-1.0 (base meshes)',
        commercialSafe: true,
        redistributable: true,
        importMode: 'generator+glb',
        formats: ['glb', 'fbx', 'usd'],
        supportsParametricShape: true,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Local headless image-to-3D engine (MPFB2 HD / Vitruvian CC0), 4K/8K SkinGen PBR, Digital Human Shaders v2 (10-zone skin, 4-layer eyes, Kajiya-Kay hair), ARKit-52.',
    },
    mhr: {
        id: 'mhr',
        name: 'Meta Momentum Human Rig (MHR)',
        sourceUrl: 'https://github.com/facebookresearch/MHR',
        license: 'Apache-2.0',
        commercialSafe: true,
        redistributable: true,
        importMode: 'generator+glb',
        formats: ['glb', 'fbx'],
        supportsParametricShape: true,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Anatomically-inspired 127-joint full-body parametric digital human with multi-LOD meshes, pose-corrective blendshapes, and facial blendshapes.',
    },
    anny: {
        id: 'anny',
        name: 'Naver Labs Anny',
        sourceUrl: 'https://github.com/naver/anny',
        license: 'Apache-2.0 (code) + CC0-1.0 (MakeHuman assets)',
        commercialSafe: true,
        redistributable: true,
        importMode: 'generator+glb',
        formats: ['glb'],
        supportsParametricShape: true,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Differentiable Apache-2.0 parametric full-body human model built on MakeHuman/MPFB2 topology.',
    },
    cc5: {
        id: 'cc5',
        name: 'Reallusion Character Creator 4/5 (CC4/CC5)',
        sourceUrl: 'https://www.reallusion.com/character-creator/',
        license: 'Proprietary (BYO user-licensed export)',
        commercialSafe: true,
        redistributable: false,
        importMode: 'byo_glb',
        formats: ['glb', 'fbx'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Direct adapter for user-exported CC4/CC5 GLBs (`CC_Base_*` rig, Digital Human Skin/Eye/Tearline/Occlusion/Hair material slots, ARKit/iClone facial blendshapes). Zero Reallusion assets bundled.',
    },
    metahuman: {
        id: 'metahuman',
        name: 'Unreal Engine MetaHuman',
        sourceUrl: 'https://www.unrealengine.com/en-US/metahuman',
        license: 'Proprietary / Unreal EULA (BYO user-licensed export)',
        commercialSafe: true,
        redistributable: false,
        importMode: 'byo_glb',
        formats: ['glb', 'fbx', 'usd'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Direct adapter for user-exported MetaHuman / UE5 Manny-Quinn GLBs (5-bone spine, twist bones, RigLogic/ARKit-52 blendshapes). Zero Epic assets bundled.',
    },
    vrm: {
        id: 'vrm',
        name: 'VRM 0.x / 1.0 Humanoid Avatar',
        sourceUrl: 'https://vrm.dev/',
        license: 'Open Standard (per-asset license)',
        commercialSafe: true,
        redistributable: true,
        importMode: 'byo_glb',
        formats: ['vrm', 'glb'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Reads `VRMC_vrm` / `VRM` humanoid bone tables and facial expression presets natively.',
    },
    mixamo: {
        id: 'mixamo',
        name: 'Mixamo Humanoid Rig',
        sourceUrl: 'https://www.mixamo.com/',
        license: 'Per-asset license (BYO GLB/FBX)',
        commercialSafe: true,
        redistributable: false,
        importMode: 'byo_glb',
        formats: ['glb', 'fbx'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Automatic retargeting for `mixamorig:*` and standard Mixamo humanoid skeletons.',
    },
    rigify: {
        id: 'rigify',
        name: 'Blender Rigify / HumGen3D / MB-Lab',
        sourceUrl: 'https://www.blender.org/',
        license: 'Open / per-asset license',
        commercialSafe: true,
        redistributable: true,
        importMode: 'byo_glb',
        formats: ['glb', 'fbx'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Retargets Blender Rigify (`DEF-*`, `ORG-*`), MPFB2, HumGen3D, and MB-Lab rigs cleanly to CommandAGI physics bodies.',
    },
    smplx: {
        id: 'smplx',
        name: 'SMPL / SMPL-H / SMPL-X / SKEL',
        sourceUrl: 'https://smpl-x.is.tue.mpg.de/',
        license: 'Research / Non-Commercial (BYO weights)',
        commercialSafe: false,
        redistributable: false,
        importMode: 'byo_glb',
        formats: ['glb'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Adapter for researcher-supplied SMPL/SMPL-X/SKEL GLB exports (22/55-joint kinematic tree). Zero SMPL weights bundled.',
    },
    generic_glb: {
        id: 'generic_glb',
        name: 'Generic Rigged Humanoid GLB',
        sourceUrl: null,
        license: 'Per-asset license',
        commercialSafe: true,
        redistributable: true,
        importMode: 'byo_glb',
        formats: ['glb'],
        supportsParametricShape: false,
        supportsFacialMorphs: true,
        supportsDigitalHumanShaders: true,
        supportsSoftTissue: true,
        notes: 'Fuzzy joint-name + spatial height-zone fallback retargeter so any rigged humanoid GLB works in physics immediately.',
    },
});

/** List all supported character backend specs. */
export function listCharacterBackends({ commercialSafeOnly = false } = {}) {
    const all = Object.values(CHARACTER_BACKENDS);
    return commercialSafeOnly ? all.filter(b => b.commercialSafe) : all;
}

// ============================================================================
// 1. Automatic Backend Detection
// ============================================================================

/**
 * Inspect parsed GLB meshes (from `parseGLB(..., { includeCharacterData: true })`)
 * and identify which human/character backend authored the asset.
 */
export function detectCharacterBackend(meshes, meta = null) {
    const list = Array.isArray(meshes) ? meshes : [];
    const cMeta = meta ?? list[0]?.characterMeta ?? null;
    const evidence = [];

    const allJoints = [];
    const jointSet = new Set();
    const matNames = [];
    let hasCharbabyMaterials = false;
    let morphCount = 0;

    for (const m of list) {
        if (m.skin?.joints) {
            for (const j of m.skin.joints) {
                if (!jointSet.has(j)) {
                    jointSet.add(j);
                    allJoints.push(j);
                }
            }
        }
        if (m.material?.name) matNames.push(m.material.name);
        if (m.material?.charbaby) hasCharbabyMaterials = true;
        if (m.morphTargets?.length) morphCount = Math.max(morphCount, m.morphTargets.length);
    }

    const pick = (backendId, confidence) => {
        const spec = CHARACTER_BACKENDS[backendId] ?? CHARACTER_BACKENDS.generic_glb;
        return {
            backend: spec.id,
            name: spec.name,
            confidence,
            evidence,
            license: spec.license,
            commercialSafe: spec.commercialSafe,
            redistributable: spec.redistributable,
            hasCharbabyShaders: hasCharbabyMaterials,
            hasFacialMorphs: morphCount > 0,
            morphCount,
            jointCount: allJoints.length,
        };
    };

    // 1. Built-in MakeHuman packed person extension
    if (list.some(m => m.person)) {
        evidence.push('extras.makehuman packed person data');
        return pick('makehuman_cc0', 1.0);
    }

    // 2. charbaby (`extras.charbaby` on materials or document extras/generator)
    const gen = String(cMeta?.generator ?? '').toLowerCase();
    if (hasCharbabyMaterials || cMeta?.extras?.charbaby || gen.includes('charbaby')) {
        if (hasCharbabyMaterials) evidence.push('material extras.charbaby shader descriptors');
        if (cMeta?.extras?.charbaby) evidence.push('document extras.charbaby metadata');
        if (gen.includes('charbaby')) evidence.push(`generator=${cMeta.generator}`);
        return pick('charbaby', 0.99);
    }

    // 3. VRM 0.x / 1.0 extension
    if (cMeta?.vrmVersion || cMeta?.vrmHumanBones) {
        evidence.push(`VRM ${cMeta.vrmVersion ?? 'humanoid'} extension`);
        return pick('vrm', 0.99);
    }

    const joinedJoints = allJoints.join(' ');
    const lowerJoints = allJoints.map(j => j.toLowerCase());
    const joinedMats = matNames.join(' ');

    // 4. Reallusion Character Creator 4 / 5
    const ccCount = allJoints.filter(j => /^CC_Base_/i.test(j) || /^RL_/i.test(j)).length;
    if (ccCount >= 4 || /Std_Skin_Head|Std_Cornea_L|Std_Tearline/i.test(joinedMats)) {
        evidence.push(`${ccCount} CC_Base_/RL_ joints`, ...(matNames.filter(n => /^Std_/i.test(n)).slice(0, 3)));
        return pick('cc5', 0.97);
    }

    // 5. Meta Momentum Human Rig (MHR)
    const mhrMarkers = lowerJoints.filter(j =>
        j.startsWith('mhr_') || j === 'c_spine0' || j === 'l_uparm' || j === 'r_uparm' || j === 'l_lowarm' || j === 'c_pelvis'
    ).length;
    if (gen.includes('mhr') || gen.includes('momentum') || cMeta?.extras?.mhr || mhrMarkers >= 3) {
        evidence.push(`MHR markers (${mhrMarkers})`);
        return pick('mhr', 0.95);
    }

    // 6. Unreal MetaHuman / UE5 Manny-Quinn skeleton
    const hasUeSpine = lowerJoints.includes('spine_03') && (lowerJoints.includes('spine_04') || lowerJoints.includes('spine_05'));
    const hasUeLimbs = lowerJoints.includes('upperarm_l') && lowerJoints.includes('lowerarm_l') && lowerJoints.includes('calf_l');
    if (hasUeSpine || hasUeLimbs || /MI_Head_Synthesized|MetaHuman/i.test(joinedMats) || gen.includes('unreal')) {
        evidence.push('UE5/MetaHuman joint hierarchy (spine_01..05 / upperarm_l / calf_l)');
        return pick('metahuman', 0.95);
    }

    // 7. Adobe Mixamo
    const mixamoCount = allJoints.filter(j => /^mixamorig[:_]/i.test(j)).length;
    if (mixamoCount >= 4) {
        evidence.push(`${mixamoCount} mixamorig:* joints`);
        return pick('mixamo', 0.97);
    }

    // 8. Naver Anny
    if (gen.includes('anny') || cMeta?.extras?.anny) {
        evidence.push('Anny metadata');
        return pick('anny', 0.95);
    }

    // 9. Blender Rigify / MPFB2 / HumGen3D / MB-Lab
    const rigifyCount = allJoints.filter(j => /^(DEF|ORG|MCH)[-_]/i.test(j) || /^upper_arm\.[LR]$/i.test(j) || /^shin\.[LR]$/i.test(j)).length;
    if (rigifyCount >= 4 || /HG_Body|MBlab_/i.test(joinedMats)) {
        evidence.push(`${rigifyCount} Rigify/Blender deformation joints`);
        return pick('rigify', 0.92);
    }

    // 10. SMPL / SMPL-H / SMPL-X / SKEL
    const smplMarkers = ['left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_collar', 'right_collar', 'spine1', 'spine2', 'spine3']
        .filter(n => lowerJoints.includes(n)).length;
    if (smplMarkers >= 5 || gen.includes('smpl')) {
        evidence.push(`${smplMarkers}/9 SMPL-X canonical joint names`);
        return pick('smplx', 0.94);
    }

    // 11. CommandAGI native 17-segment naming (MakeHuman / MPFB2 plain GLB)
    const cagiCount = CANONICAL_HUMAN_SEGMENTS.filter(s => lowerJoints.includes(s)).length;
    if (cagiCount >= 10) {
        evidence.push(`${cagiCount}/17 canonical CommandAGI segment joints`);
        return pick('makehuman_cc0', 0.90);
    }

    evidence.push(`${allJoints.length} rigged joints (fuzzy/spatial retargeting)`);
    return pick('generic_glb', allJoints.length > 0 ? 0.75 : 0.35);
}

// ============================================================================
// 2. Universal Bone Retargeter (ANY Rig -> 17 Canonical CommandAGI Segments)
// ============================================================================

const VRM_BONE_TO_SEGMENT = Object.freeze({
    hips: 'pelvis',
    spine: 'abdomen',
    chest: 'chest',
    upperChest: 'chest',
    neck: 'neck',
    head: 'head',
    jaw: 'head',
    leftEye: 'head',
    rightEye: 'head',
    leftShoulder: 'chest',
    rightShoulder: 'chest',
    leftUpperArm: 'upper_arm_l',
    rightUpperArm: 'upper_arm_r',
    leftLowerArm: 'forearm_l',
    rightLowerArm: 'forearm_r',
    leftHand: 'hand_l',
    rightHand: 'hand_r',
    leftUpperLeg: 'thigh_l',
    rightUpperLeg: 'thigh_r',
    leftLowerLeg: 'shin_l',
    rightLowerLeg: 'shin_r',
    leftFoot: 'foot_l',
    rightFoot: 'foot_r',
    leftToes: 'foot_l',
    rightToes: 'foot_r',
});

/** Detect anatomical side ('l' | 'r' | null) across all major rigging conventions. */
function detectJointSide(rawName) {
    const s = String(rawName ?? '');
    // Explicit left/right words (case-insensitive, camelCase-aware)
    if (/(?:^|[^a-z])left(?:$|[^a-z])|Left(?=[A-Z0-9_.-]|$)/i.test(s) && /left/i.test(s)) return 'l';
    if (/(?:^|[^a-z])right(?:$|[^a-z])|Right(?=[A-Z0-9_.-]|$)/i.test(s) && /right/i.test(s)) return 'r';
    // Prefixes: CC_Base_L_*, L_*, l_*, Left*
    if (/(?:^|[:_.-])(?:l|lt)[_.-]/i.test(s) || /^l[A-Z]/.test(s)) return 'l';
    if (/(?:^|[:_.-])(?:r|rt)[_.-]/i.test(s) || /^r[A-Z]/.test(s)) return 'r';
    // Suffixes: *_l, *.L, *_L, *_l_01, *.L.001, *_twist_01_l
    if (/[_.-](?:l|lt)(?:[_.-]?\d+)?$/i.test(s)) return 'l';
    if (/[_.-](?:r|rt)(?:[_.-]?\d+)?$/i.test(s)) return 'r';
    return null;
}

/** Map a single joint name onto one of `CANONICAL_HUMAN_SEGMENTS` (or null if unknown). */
export function mapJointNameToSegment(rawName) {
    if (!rawName) return null;
    const orig = String(rawName).trim();
    const low = orig.toLowerCase();

    // Direct canonical match first
    if (CANONICAL_HUMAN_SEGMENTS.includes(low)) return low;

    // Strip common rig prefixes before matching
    const clean = low
        .replace(/^(?:mixamorig\d*[:_]|cc_base_|rl_|def[-_]|org[-_]|mch[-_]|mhr_|valvebiped\.bip01[_ ]|bip001[_ ]|bip01[_ ]|armature[_:]|root[_:]|jnt_|sk_|b_)/i, '')
        .replace(/^c_/, '');

    const side = detectJointSide(orig);

    // 1. Head / facial / eyes / jaw / hair / tongue / teeth -> head
    if (/(?:^|[_.-])(head|skull|cranium|jaw|chin|mouth|lip|tongue|teeth|eye|eyeball|eyelid|brow|ear|nose|cheek|hair|ponytail|braid|facial|face)(?:$|[_.-]|\d)/.test(clean)) {
        return 'head';
    }

    // 2. Neck -> neck
    if (/(?:^|[_.-])neck/.test(clean) || clean.includes('necktwist')) {
        return 'neck';
    }

    // 3. Fingers / thumb / metacarpals / hand -> hand_l / hand_r
    if (/(?:thumb|index|middle|ring|pinky|little|finger|metacarp|carpal|palm|hand|wrist)/.test(clean)) {
        if (side) return `hand_${side}`;
        return null;
    }

    // 4. Forearm / lower arm / elbow -> forearm_l / forearm_r
    if (/(?:forearm|lowerarm|lower_arm|lowarm|elbow|radius|ulna)/.test(clean)) {
        if (side) return `forearm_${side}`;
        return null;
    }

    // 5. Clavicle / scapula / collar -> chest (structural shoulder girdle attached to thorax)
    if (/(?:clavicle|collar|scapula|shoulder_girdle)/.test(clean)) {
        return 'chest';
    }

    // 6. Upper arm / shoulder / humerus / deltoid -> upper_arm_l / upper_arm_r
    if (/(?:upperarm|upper_arm|uparm|humerus|bicep|tricep|deltoid|shoulder)/.test(clean)) {
        if (side) return `upper_arm_${side}`;
        return null;
    }

    // 7. Foot / ankle / toe / heel / ball -> foot_l / foot_r
    if (/(?:foot|feet|ankle|toe|ball|heel|metatarsal|calcaneus)/.test(clean)) {
        if (side) return `foot_${side}`;
        return null;
    }

    // 8. Shin / calf / lower leg / knee (including Mixamo's `LeftLeg`/`RightLeg` which is always the shin) -> shin_l / shin_r
    if (/(?:shin|calf|lowerleg|lower_leg|lowleg|leg_lower|tibia|fibula|knee|upleg_lower)/.test(clean) || (side && /(?:left|right|^|[_.-])leg(?:$|[_.-]|\d)/.test(clean) && !/(?:up|upper)leg/.test(clean))) {
        if (side) return `shin_${side}`;
        return null;
    }

    // 9. Thigh / upper leg / femur / hip_l / hip_r -> thigh_l / thigh_r
    if (/(?:thigh|upperleg|upper_leg|upleg|femur|quad|hamstring)/.test(clean) || (/(?:^|[_.-])hip(?:$|[_.-]|\d)/.test(clean) && side)) {
        if (side) return `thigh_${side}`;
        return null;
    }

    // 10. Pelvis / hips / root / butt / glute -> pelvis
    if (/(?:pelvis|hips|hip_center|cog|sacrum|butt|glute|crotch|waist_base)/.test(clean) || clean === 'root' || clean === 'hip' || clean === 'bone_root') {
        return 'pelvis';
    }

    // 10b. Rigify `spine.001..006` (check before generic `spine*` rules!)
    const rigifySpine = /^spine\.00(\d)$/.exec(clean);
    if (rigifySpine) {
        const n = Number(rigifySpine[1]);
        if (n <= 1) return 'abdomen';
        if (n <= 3) return 'chest';
        if (n <= 5) return 'neck';
        return 'head';
    }

    // 11. Chest / thorax / ribcage / breast / upper spine -> chest
    if (/(?:chest|thorax|rib|sternum|pectoral|breast|boob|upperchest|spine_?0?[2-9]|spine[2-9])/.test(clean)) {
        return 'chest';
    }

    // 12. Abdomen / waist / lower spine -> abdomen
    if (/(?:abdomen|waist|belly|stomach|lumbar|spine_?0?1|spine1|spine_lower|spine$)/.test(clean)) {
        return 'abdomen';
    }

    // Generic `arm` with side (Mixamo `LeftArm`/`RightArm` is upper arm)
    if (side && /(?:left|right|^|[_.-])arm(?:$|[_.-]|\d)/.test(clean)) return `upper_arm_${side}`;

    return null;
}

/**
 * Spatial height-zone fallback for completely unknown joint names (e.g. `Bone_014`).
 * Uses normalized standing height (`zNorm` in [0, 1]) and lateral offset along the wider horizontal axis (`latAxis`).
 */
function inferSegmentBySpatialPosition(pos, zMin, zSpan, centerLat, latAxis = 0) {
    if (!pos || zSpan < 1e-3) return 'pelvis';
    const zn = (pos[2] - zMin) / zSpan;
    const dLat = pos[latAxis] - centerLat;
    const side = dLat >= 0 ? 'l' : 'r';
    const lat = Math.abs(dLat) / zSpan;

    if (zn >= 0.87) return 'head';
    if (zn >= 0.81) return 'neck';
    if (zn >= 0.56) {
        if (lat > 0.24) return `hand_${side}`;
        if (lat > 0.16) return `forearm_${side}`;
        if (lat > 0.09) return `upper_arm_${side}`;
        return zn >= 0.66 ? 'chest' : 'abdomen';
    }
    if (zn >= 0.46) {
        if (lat > 0.22) return `hand_${side}`;
        return 'pelvis';
    }
    if (zn >= 0.27) return `thigh_${side}`;
    if (zn >= 0.07) return `shin_${side}`;
    return `foot_${side}`;
}

/**
 * Retarget an arbitrary character rig's joint list onto CommandAGI's 17 canonical segments.
 * Returns `{ jointToSegment, segmentNames, mappedByName, mappedByVrm, mappedBySpatial, unmapped, coverage }`.
 */
export function retargetRigToCommandAGI(jointNames, { vrmHumanBones = null, jointWorldPositions = null } = {}) {
    const names = Array.isArray(jointNames) ? jointNames : [];
    const segIndexOf = new Map(CANONICAL_HUMAN_SEGMENTS.map((s, i) => [s, i]));

    // Invert VRM humanBones (boneKey -> nodeName) to nodeName -> canonical segment
    const vrmByNode = new Map();
    if (vrmHumanBones && typeof vrmHumanBones === 'object') {
        for (const [vrmBone, nodeName] of Object.entries(vrmHumanBones)) {
            const seg = VRM_BONE_TO_SEGMENT[vrmBone];
            if (seg && nodeName) vrmByNode.set(nodeName, seg);
            else if (nodeName && /^(left|right)(Thumb|Index|Middle|Ring|Little)/i.test(vrmBone)) {
                vrmByNode.set(nodeName, vrmBone.startsWith('left') ? 'hand_l' : 'hand_r');
            }
        }
    }

    // Precompute vertical bounds and auto-detect lateral (left/right) axis (X in standard glTF, Y in CommandAGI native)
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity;
    let xSum = 0, ySum = 0, xyCount = 0;
    if (jointWorldPositions && jointWorldPositions.length >= names.length * 3) {
        for (let i = 0; i < names.length; i++) {
            const x = jointWorldPositions[i * 3];
            const y = jointWorldPositions[i * 3 + 1];
            const z = jointWorldPositions[i * 3 + 2];
            if (Number.isFinite(z)) {
                if (x < xMin) xMin = x; if (x > xMax) xMax = x;
                if (y < yMin) yMin = y; if (y > yMax) yMax = y;
                if (z < zMin) zMin = z; if (z > zMax) zMax = z;
                xSum += x; ySum += y; xyCount++;
            }
        }
    }
    const zSpan = Number.isFinite(zMax - zMin) && zMax > zMin ? zMax - zMin : 0;
    const latAxis = (xMax - xMin) >= (yMax - yMin) ? 0 : 1;
    const centerLat = xyCount > 0 ? (latAxis === 0 ? xSum / xyCount : ySum / xyCount) : 0;

    const jointToSegment = new Int16Array(names.length);
    const segmentNames = new Array(names.length);
    let mappedByVrm = 0, mappedByName = 0, mappedBySpatial = 0;
    const unmapped = [];
    const coveredSegments = new Set();

    for (let i = 0; i < names.length; i++) {
        const jName = names[i];
        let seg = vrmByNode.get(jName) ?? null;
        if (seg) {
            mappedByVrm++;
        } else {
            seg = mapJointNameToSegment(jName);
            if (seg) {
                mappedByName++;
            } else if (zSpan > 10) {
                const pos = [jointWorldPositions[i * 3], jointWorldPositions[i * 3 + 1], jointWorldPositions[i * 3 + 2]];
                seg = inferSegmentBySpatialPosition(pos, zMin, zSpan, centerLat, latAxis);
                mappedBySpatial++;
            } else {
                seg = 'pelvis';
                unmapped.push(jName);
            }
        }
        const idx = segIndexOf.get(seg) ?? 0;
        jointToSegment[i] = idx;
        segmentNames[i] = CANONICAL_HUMAN_SEGMENTS[idx];
        coveredSegments.add(CANONICAL_HUMAN_SEGMENTS[idx]);
    }

    return {
        jointToSegment,
        segmentNames,
        mappedByVrm,
        mappedByName,
        mappedBySpatial,
        unmapped,
        coveredSegments: [...coveredSegments],
        coverage: coveredSegments.size / CANONICAL_HUMAN_SEGMENTS.length,
    };
}

/**
 * Collapse arbitrary multi-bone skin weights per vertex onto normalized top-4
 * CommandAGI canonical segment indices (`Uint8Array` + `Float32Array`).
 */
export function collapseSkinWeightsToSegments(skinIndex, skinWeight, jointToSegment) {
    const vertCount = Math.floor(skinWeight.length / 4);
    const outIndex = new Uint8Array(vertCount * 4);
    const outWeight = new Float32Array(vertCount * 4);
    const segAccum = new Float32Array(CANONICAL_HUMAN_SEGMENTS.length);

    for (let v = 0; v < vertCount; v++) {
        segAccum.fill(0);
        let total = 0;
        for (let c = 0; c < 4; c++) {
            const j = skinIndex[v * 4 + c];
            const w = skinWeight[v * 4 + c];
            if (!(w > 1e-6)) continue;
            const seg = j < jointToSegment.length ? jointToSegment[j] : 0;
            segAccum[seg] += w;
            total += w;
        }
        if (!(total > 1e-6)) {
            outIndex[v * 4] = 0;
            outWeight[v * 4] = 1.0;
            continue;
        }
        // Pick up to 4 strongest unique segments and normalize
        const topIdx = [0, 0, 0, 0];
        const topW = [0, 0, 0, 0];
        for (let s = 0; s < segAccum.length; s++) {
            const w = segAccum[s];
            if (w <= topW[3]) continue;
            let k = 3;
            while (k > 0 && w > topW[k - 1]) {
                topW[k] = topW[k - 1];
                topIdx[k] = topIdx[k - 1];
                k--;
            }
            topW[k] = w;
            topIdx[k] = s;
        }
        const sum4 = topW[0] + topW[1] + topW[2] + topW[3];
        const inv = sum4 > 1e-6 ? 1 / sum4 : 1;
        for (let c = 0; c < 4; c++) {
            outIndex[v * 4 + c] = topIdx[c];
            outWeight[v * 4 + c] = topW[c] * inv;
        }
    }
    return { index: outIndex, weight: outWeight };
}

// ============================================================================
// 3. Universal Facial Expression & Dynamic Wrinkle Mapper (ARKit-52 / VRM / MHR / CC5 / MetaHuman)
// ============================================================================

const EXPRESSION_ALIASES = Object.freeze({
    jaw_open: ['jawOpen', 'Jaw_Open', 'mouthOpen', 'aa', 'A', 'V_Open', 'CTRL_expressions_jawOpen'],
    smile: ['mouthSmileLeft', 'mouthSmileRight', 'Mouth_Smile_L', 'Mouth_Smile_R', 'happy', 'joy', 'smile'],
    frown: ['mouthFrownLeft', 'mouthFrownRight', 'Mouth_Frown_L', 'Mouth_Frown_R', 'sad', 'sorrow', 'frown'],
    brow_up: ['browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'Brow_Raise_Inner_L', 'Brow_Raise_Inner_R', 'surprised'],
    brow_down: ['browDownLeft', 'browDownRight', 'Brow_Drop_L', 'Brow_Drop_R', 'angry', 'furrow'],
    blink: ['eyeBlinkLeft', 'eyeBlinkRight', 'Eye_Blink_L', 'Eye_Blink_R', 'blink', 'blinkLeft', 'blinkRight'],
    blink_l: ['eyeBlinkLeft', 'Eye_Blink_L', 'blinkLeft'],
    blink_r: ['eyeBlinkRight', 'Eye_Blink_R', 'blinkRight'],
    lip_pucker: ['mouthPucker', 'mouthFunnel', 'Mouth_Pucker', 'ou', 'oh', 'O', 'U'],
    lip_wide: ['mouthStretchLeft', 'mouthStretchRight', 'ee', 'ih', 'E', 'I'],
    cheek_puff: ['cheekPuff', 'Cheek_Puff_L', 'Cheek_Puff_R'],
});

/**
 * Translate CommandAGI organic face/speech weights into a target backend's morph-target weights.
 * Supports direct ARKit-52 pass-through PLUS canonical aliases (`jaw_open`, `smile`, `blink`, etc.).
 */
export function mapFacialExpressionToMorphs(targetNames, faceWeights) {
    if (!faceWeights || !Array.isArray(targetNames) || !targetNames.length) return {};
    const out = {};
    const lowerMap = new Map(targetNames.map(n => [String(n).toLowerCase(), n]));

    // 1. Direct pass-through (exact or case-insensitive ARKit-52 / VRM / CC5 / MHR names)
    for (const [key, val] of Object.entries(faceWeights)) {
        if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) < 1e-5) continue;
        const exact = lowerMap.get(key.toLowerCase());
        if (exact) {
            out[exact] = Math.max(0, Math.min(1, val));
            continue;
        }
        // 2. Canonical CommandAGI expression alias expansion
        const aliases = EXPRESSION_ALIASES[key.toLowerCase()];
        if (aliases) {
            for (const alias of aliases) {
                const hit = lowerMap.get(alias.toLowerCase());
                if (hit) out[hit] = Math.max(out[hit] ?? 0, Math.max(0, Math.min(1, val)));
            }
        }
    }
    return out;
}

/**
 * Derive the 3-channel Digital Human Shaders v2 dynamic wrinkle weights
 * `[browFrown, browRaise, smileCrease]` from either CommandAGI face weights or ARKit-52 weights.
 */
export function computeExpressionWrinkleWeights(faceWeights) {
    if (!faceWeights || typeof faceWeights !== 'object') return [0, 0, 0];
    const g = (...keys) => {
        let best = 0;
        for (const k of keys) {
            const v = faceWeights[k];
            if (typeof v === 'number' && Number.isFinite(v) && v > best) best = v;
        }
        return Math.max(0, Math.min(1, best));
    };
    const browFrown = g('brow_down', 'browDownLeft', 'browDownRight', 'Brow_Drop_L', 'Brow_Drop_R', 'angry');
    const browRaise = g('brow_up', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'Brow_Raise_Inner_L', 'surprised');
    const smileCrease = g('smile', 'mouthSmileLeft', 'mouthSmileRight', 'cheekSquintLeft', 'cheekSquintRight', 'happy');
    return [browFrown, browRaise, smileCrease];
}

// ============================================================================
// 4. Universal Digital Human Material Classifier (charbaby / CC5 / MetaHuman / MakeHuman / MHR / VRM)
// ============================================================================

/**
 * Classify any character mesh/material into a unified Digital Human Shaders v2 config
 * (`shader`: 'skin' | 'cornea' | 'iris' | 'eye_occlusion' | 'tearline' | 'hair_card' | 'eyelash' | 'eyebrow' | 'teeth' | 'garment').
 * Preserves `material.charbaby` verbatim when present, and upgrades CC5, MetaHuman, MakeHuman, MHR, VRM, Mixamo, and Rigify automatically.
 */
export function classifyCharacterMaterial(mesh, backendId = 'generic_glb') {
    const mat = mesh?.material ?? {};
    if (mat.charbaby && typeof mat.charbaby === 'object' && mat.charbaby.shader) {
        return { ...mat.charbaby, source: 'extras.charbaby', backend: backendId };
    }
    const label = `${mesh?.name ?? ''} ${mat.name ?? ''}`.toLowerCase();

    if (/tearline|tear_line|meniscus|caruncle/.test(label)) {
        return { shader: 'tearline', tearline_opacity: 0.28, tearline_ior: 1.35, tearline_roughness: 0.03, source: 'classified', backend: backendId };
    }
    if (/eye_?occlusion|eye_?ao|eye_?shadow/.test(label)) {
        return { shader: 'eye_occlusion', eye_occlusion_opacity: 0.34, source: 'classified', backend: backendId };
    }
    if (/cornea|eye_?moisture|eye_?wet|eye_?shell/.test(label)) {
        return { shader: 'cornea', source: 'classified', backend: backendId };
    }
    if (/iris|eyeball|std_eye|mi_eye|eye_l|eye_r|\beyes\b/.test(label)) {
        return { shader: 'iris', iris_roughness: 0.14, iris_parallax_depth: 0.028, source: 'classified', backend: backendId };
    }
    if (/eyelash|lash/.test(label)) {
        return { shader: 'eyelash', source: 'classified', backend: backendId };
    }
    if (/eyebrow|\bbrow\b|\bbrows\b/.test(label)) {
        return { shader: 'eyebrow', use_3d_brows: true, source: 'classified', backend: backendId };
    }
    if (/hair|scalp_card|ponytail|braid|beard|mustache|goatee|groom/.test(label)) {
        return { shader: 'hair_card', roughness: 0.38, anisotropy_strength: 0.62, two_pass_alpha: false, source: 'classified', backend: backendId };
    }
    if (/teeth|tooth|tongue|gum|oral|saliva/.test(label)) {
        return { shader: 'teeth', roughness: 0.22, clearcoat: 0.45, source: 'classified', backend: backendId };
    }
    if (/shirt|pant|trouser|jacket|coat|vest|dress|skirt|shoe|boot|sneaker|hat|helmet|glove|glass|outfit|footwear|cloth|suit|apron|uniform|garment|sock/.test(label)) {
        return { shader: 'garment', roughness: mat.roughness ?? 0.78, source: 'classified', backend: backendId };
    }
    if (/skin|body|head|face|arm|leg|hand|torso|std_skin|mi_head|mi_body|mhr_body|smpl|hg_body|human/.test(label)) {
        return {
            shader: 'skin',
            sss_strength: 0.36,
            sss_falloff_rgb: [0.85, 0.34, 0.28],
            oil_specular_strength: 0.16,
            oil_specular_roughness: 0.28,
            sheen_intensity: 0.20,
            sheen_roughness: 0.68,
            cavity_ao_strength: 0.65,
            source: 'classified',
            backend: backendId,
        };
    }
    return { shader: 'garment', roughness: mat.roughness ?? 0.72, source: 'fallback', backend: backendId };
}

// ============================================================================
// 5. Universal SkinnedLook Builder (Plug ANY Character Backend into CommandAGI Physics!)
// ============================================================================

/**
 * Build a CommandAGI `SkinnedLook` from ANY rigged character GLB
 * (`charbaby`, `mhr`, `anny`, `cc5`, `metahuman`, `vrm`, `mixamo`, `rigify`, `smplx`, `generic_glb`),
 * producing the EXACT same runtime contract as `sim-mesh.js`'s MakeHuman `skinnedLook`:
 *   - 17 canonical Rapier rigid body slots (`pelvis`..`foot_r`)
 *   - Grounded standing alignment (`zMin = 0` at `person.at[2]`, scaled cleanly to `person.look.height_m`)
 *   - Live ARKit-52 / facial morph targets + dynamic expression wrinkle weights
 *   - Optional 6-layer `AnatomicalSoftTissueSolver` attachment (`liveSoftTissue: true`)
 *   - Digital Human Shaders v2 material configs + embedded glTF textures
 */
export function buildUniversalSkinnedLook(person, meshes, bodies, opts = {}) {
    const list = Array.isArray(meshes) ? meshes : [];
    const skinnedMeshes = list.filter(m => m.skin && m.positions?.length);
    if (!skinnedMeshes.length) return null;

    const cMeta = list[0]?.characterMeta ?? null;
    const detection = detectCharacterBackend(list, cMeta);
    const look = person.look ?? {};
    const anatomySpec = resolveAnatomySpecFromLook(look);
    const targetHeightMm = (Number.isFinite(look.height_m) ? look.height_m : anatomySpec.skeletal.statureM) * 1000;

    // 1. Compute global bind-pose bounding box across all skinned meshes (mm, Z-up)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const m of skinnedMeshes) {
        const pos = m.positions;
        for (let i = 0; i < pos.length; i += 3) {
            const x = pos[i], y = pos[i + 1], z = pos[i + 2];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
    }
    const rawH = Math.max(1e-3, maxZ - minZ);
    const scale = targetHeightMm / rawH;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    // Most external character standards (glTF/Blender/CC5/MetaHuman/VRM/Mixamo/MHR/charbaby)
    // face +Z in glTF Y-up, which `parseGLB` maps to -Y in CommandAGI Z-up (`(x, -z, y)`).
    // CommandAGI humans face +X (`yaw = 0` -> +X), so rotating by +90 deg around Z aligns -Y -> +X.
    // Callers can override with `look.modelYawOffsetRad`.
    const modelYawOffset = Number.isFinite(look.modelYawOffsetRad)
        ? look.modelYawOffsetRad
        : (detection.backend === 'makehuman_cc0' ? 0 : Math.PI / 2);
    const yaw = (person.yaw ?? 0) + modelYawOffset;
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const at = person.at ?? [0, 0, 0];

    // 2. Build canonical 17-segment slot table bound to the scene's actual Rapier bodies
    const byId = new Map((bodies ?? []).map(b => [b.id, b]));
    const slots = [];
    const slotOf = new Map();
    const carried = person.carried instanceof Map ? person.carried : new Map();
    for (const seg of CANONICAL_HUMAN_SEGMENTS) {
        const id = bodyId(person.id, carried.get(seg) ?? seg);
        if (!slotOf.has(id)) {
            slotOf.set(id, slots.length);
            slots.push(id);
        }
    }
    const start = slots.map(id => {
        const b = person.rest?.[id] ?? byId.get(id);
        return b ? { p: b.p ?? b.at ?? [0, 0, 0], q: b.q ?? b.rot ?? [0, 0, 0, 1] } : { p: [0, 0, 0], q: [0, 0, 0, 1] };
    });

    // 3. Retarget each skinned mesh, normalize into world rest pose (mm), and attach Digital Human shader descriptors
    const outMeshes = [];
    const retargetReports = [];
    let primarySkinMesh = null;

    for (const m of skinnedMeshes) {
        const retarget = retargetRigToCommandAGI(m.skin.joints, {
            vrmHumanBones: cMeta?.vrmHumanBones ?? null,
            jointWorldPositions: m.skin.jointWorldPositions ?? null,
        });
        retargetReports.push({ mesh: m.name, ...retarget });

        const { index, weight } = collapseSkinWeightsToSegments(m.skin.index, m.skin.weight, retarget.jointToSegment);
        const vertCount = Math.floor(m.positions.length / 3);
        const rest = new Float32Array(vertCount * 3);
        const restNormals = new Float32Array(vertCount * 3);
        for (let i = 0; i < vertCount; i++) {
            const lx = (m.positions[3 * i] - cx) * scale;
            const ly = (m.positions[3 * i + 1] - cy) * scale;
            const lz = (m.positions[3 * i + 2] - minZ) * scale;
            rest[3 * i] = at[0] * 1000 + cs * lx - sn * ly;
            rest[3 * i + 1] = at[1] * 1000 + sn * lx + cs * ly;
            rest[3 * i + 2] = at[2] * 1000 + lz;

            const nx = m.normals?.[3 * i] ?? 0;
            const ny = m.normals?.[3 * i + 1] ?? 0;
            const nz = m.normals?.[3 * i + 2] ?? 1;
            restNormals[3 * i] = cs * nx - sn * ny;
            restNormals[3 * i + 1] = sn * nx + cs * ny;
            restNormals[3 * i + 2] = nz;
        }

        // Transform sparse morph targets by the exact same scale & yaw so facial/ARKit morphs move in world rest space!
        let face = null;
        if (m.morphTargets?.length) {
            face = m.morphTargets.map(t => {
                const d = new Float32Array(t.d.length);
                for (let k = 0; k < t.d.length; k += 3) {
                    const dx = t.d[k] * scale;
                    const dy = t.d[k + 1] * scale;
                    const dz = t.d[k + 2] * scale;
                    d[k] = cs * dx - sn * dy;
                    d[k + 1] = sn * dx + cs * dy;
                    d[k + 2] = dz;
                }
                return { name: t.name, idx: t.idx, d };
            });
        }

        const colors = m.colors instanceof Float32Array && m.colors.length === vertCount * 3
            ? new Float32Array(m.colors)
            : (() => {
                const arr = new Float32Array(vertCount * 3);
                const col = m.color ?? [0.85, 0.85, 0.85];
                for (let i = 0; i < vertCount; i++) {
                    arr[3 * i] = col[0];
                    arr[3 * i + 1] = col[1];
                    arr[3 * i + 2] = col[2];
                }
                return arr;
            })();

        const digitalHuman = classifyCharacterMaterial(m, detection.backend);
        const partName = digitalHuman.shader === 'skin' && !primarySkinMesh ? 'skin' : (m.name || digitalHuman.shader);

        const part = {
            name: partName,
            originalName: m.name,
            rest,
            restNormals,
            index,
            weight,
            colors,
            ...(m.uvs ? { uvs: m.uvs } : {}),
            material: { ...(m.material ?? {}), digitalHuman },
            ...(face ? { face, targetNames: face.map(f => f.name) } : {}),
            positions: new Float32Array(rest),
            normals: new Float32Array(restNormals),
        };
        if (partName === 'skin') primarySkinMesh = part;
        outMeshes.push(part);
    }

    // 4. Optional 6-layer biomechanical soft-tissue solver attachment on the primary skin mesh
    //    (so external charbaby / CC5 / MetaHuman / MHR / VRM bodies ALSO respond to muscle contraction & contact compression!)
    let softTissueSolver = null;
    let skinProfile = null;
    if (primarySkinMesh && (look.liveSoftTissue || opts.attachSoftTissue)) {
        try {
            // Compute local-space (mm, facing +X, feet at z=0) coordinates for anatomical mapping
            const vCount = primarySkinMesh.rest.length / 3;
            const localRest = new Float32Array(primarySkinMesh.rest.length);
            const c0 = Math.cos(-(person.yaw ?? 0)), s0 = Math.sin(-(person.yaw ?? 0));
            for (let i = 0; i < vCount; i++) {
                const rx = primarySkinMesh.rest[3 * i] - at[0] * 1000;
                const ry = primarySkinMesh.rest[3 * i + 1] - at[1] * 1000;
                const rz = primarySkinMesh.rest[3 * i + 2] - at[2] * 1000;
                localRest[3 * i] = c0 * rx - s0 * ry;
                localRest[3 * i + 1] = s0 * rx + c0 * ry;
                localRest[3 * i + 2] = rz;
            }
            const tissueMap = buildSixLayerTissueMap(
                localRest,
                primarySkinMesh.restNormals,
                slots,
                primarySkinMesh.index,
                primarySkinMesh.weight,
                anatomySpec,
                {}
            );
            if (tissueMap) {
                skinProfile = { tissueMap };
                primarySkinMesh.weld = tissueMap.weld;
                softTissueSolver = new SoftTissueBodySolver(tissueMap, anatomySpec);
            }
        } catch {
            // Non-standard partial/stylized mesh topology: gracefully keep clean DQS without soft-tissue displacement
        }
    }

    const pbr = cMeta?.images?.length ? { sets: {}, images: cMeta.images } : undefined;
    const totalMorphs = outMeshes.reduce((acc, m) => Math.max(acc, m.face?.length ?? 0), 0);

    return {
        unit: person.id,
        at: [at[0] ?? 0, at[1] ?? 0, at[2] ?? 0],
        yaw: person.yaw ?? 0,
        meshes: outMeshes,
        slots,
        start,
        anatomy: anatomySpec,
        wrinkleWeights: [0, 0, 0],
        characterBackend: {
            ...detection,
            morphCount: totalMorphs,
            scaleApplied: +scale.toFixed(5),
            targetHeightMm: Math.round(targetHeightMm),
            retargetReports,
        },
        ...(pbr ? { pbr } : {}),
        ...(skinProfile ? { tissueMap: skinProfile.tissueMap } : {}),
        ...(softTissueSolver ? { softTissueSolver } : {}),
    };
}

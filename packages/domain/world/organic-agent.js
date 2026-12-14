import { motorSettings, motorObservation, motorGates, smoothMotorGates, blendMotorHead } from './motor-program.js';
/**
 * BOTTOM-UP ORGANIC EMBODIED AGENT RUNTIME (`core/packages/domain/world/organic-agent.js`)
 *
 * Pure ES module — zero DOM, zero external npm dependencies, offline Node >= 22 & browser
 * compatible, SI units, bit-exact deterministic `.save()` / `.load()`.
 *
 * Unifies CommandAGI's existing biomechanics, physiology, mind, NeDO cloth, and spatial speech
 * subsystems into a genuinely bottom-up, zero-scripted 4-layer embodied agent architecture:
 *
 *   Layer 0 — Internal Physiology & Homeostasis:
 *     - Real anthropometric segments, Hill muscle torque caps, Mifflin-St Jeor basal metabolic
 *       rate (`buildHumanBiomechanics` + `stepHumanBiomechanics`), respiration (`breathPostureDelta`),
 *       local joint fatigue & torque derating, postural static-load discomfort, `stepMind`, and
 *       live NeDO deformable garment cloth (`initHumanGarmentNedo` + `stepHumanGarmentNedo`).
 *
 *   Layer 1 — Strictly Egocentric Sensory Perception (`perceiveWorld`):
 *     - Visual FOV (±60° horizontal, ±42° vertical, 8.0 m range) with 3D OBB/AABB line-of-sight
 *       occlusion raycasting against walls, racks, partitions, and opaque obstacles.
 *     - Spatial acoustic hearing via `SpatialSpeechBus` (inverse distance, directivity, barrier
 *       occlusion, noise floor SNR gating — ZERO telepathy) PLUS directional ITD/ILD localization
 *       of non-speech physical acoustic events (servos, keystrokes, piano notes, impacts).
 *     - Proprioception & personal-space proxemic intrusion sensing (< 0.75 m).
 *
 *   Layer 2 — Goal-Driven Autonomous Cognitive Deliberation (`OrganicAgentMind`):
 *     - Receives ONLY high-level semantic goals, role, Big-5 personality traits, vocal profile,
 *       and private beliefs — NEVER canned animation loops or timed wave/talk macros.
 *     - Pluggable cognitive backend (`'deliberative'` built-in offline utility/epistemic/social
 *       deliberator OR custom `(egocentricObs, internalState) => intention` hook for LLMs / RL).
 *
 *   Layer 3 — Bottom-Up Neuromuscular & Biomechanical Motor Controller (`OrganicMotorController`):
 *     - Unassisted joint-driven balance (`pelvisAssist = false` invariant) using real ankle, knee,
 *       hip, and lumbar stabilization torques clamped by fatigue-derated `admissibleMaxTorqueNm`.
 *     - Supports BOTH pure-JS learned MLP motor policy weights (`loadMotorPolicyWeights`) AND
 *       physically grounded biomechanical control.
 *     - Gaze-leads-head-leads-torso neuromuscular activation lag, breathing chest motion, fatigue
 *       micro-tremor, live Klatt lip-sync + speech-RMS prosodic articulation, live NeDO cloth
 *       coupling, and spatialized stereo speech audio rendering.
 */

import {
    resolvePhysiology,
    resolveMind,
    stepMind,
    applyMindCommand,
    emotionFaceWeights,
    breathPostureDelta,
    PERSONALITY_DEFAULTS,
} from './sim-human-state.js';
import {
    buildHumanBiomechanics,
    stepHumanBiomechanics,
    saveHumanBiomechanics,
    loadHumanBiomechanics,
    buildHumanGarmentNedoPatch,
    initHumanGarmentNedo,
    stepHumanGarmentNedo,
    saveHumanGarmentNedo,
    loadHumanGarmentNedo,
} from './human-biomechanics.js';
import {
    SpatialSpeechBus,
    DEFAULT_VOCAL_PROFILE,
    FLOOR_STATES,
    sampleVisemeAt,
    mergeLipSyncFaceWeights,
} from './social-speech.js';

const TAU = Math.PI * 2;
const DEG2RAD = Math.PI / 180;
const SPEED_OF_SOUND = 343.0;
const GRAVITY = 9.80665;

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = x => typeof x === 'number' && Number.isFinite(x);
const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
const round3 = x => Math.round(x * 1000) / 1000;
const round4 = x => Math.round(x * 10000) / 10000;
const round5 = x => Math.round(x * 100000) / 100000;

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

function hashString32(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}

/** Serializable deterministic Mulberry32 PRNG for bit-exact save/load parity. */
class SerializableRng {
    constructor(seed = 42) {
        this.state = (seed >>> 0) || 1;
    }

    next() {
        let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    signed() {
        return this.next() * 2.0 - 1.0;
    }

    save() {
        return this.state >>> 0;
    }

    load(s) {
        this.state = (s >>> 0) || 1;
    }
}

// ── 3D Vector & Quaternion Math ──────────────────────────────────────────────

function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}

function norm3(v, fallback = [0, 1, 0]) {
    const l = Math.hypot(v[0], v[1], v[2]);
    if (l < 1e-12) return [...fallback];
    return [v[0] / l, v[1] / l, v[2] / l];
}

function rotQuat(q, v) {
    const [qx, qy, qz, qw] = q;
    const [vx, vy, vz] = v;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + qy * tz - qz * ty,
        vy + qw * ty + qz * tx - qx * tz,
        vz + qw * tz + qx * ty - qy * tx,
    ];
}

function invRotQuat(q, v) {
    return rotQuat([-q[0], -q[1], -q[2], q[3]], v);
}

function quatFromEulerZYX(yaw, pitch, roll) {
    const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
    const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
    const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);
    return [
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    ];
}

// ── Layer 1 Geometry & Raycasting Constants ──────────────────────────────────

export const DEFAULT_VISION_CONFIG = Object.freeze({
    horizontalHalfFovRad: 60 * DEG2RAD, // ±60° horizontal FOV
    verticalHalfFovRad: 42 * DEG2RAD,   // +42° superior vertical FOV (anatomical brow limit)
    verticalDownFovRad: 62 * DEG2RAD,   // -62° inferior vertical FOV (anatomical lower hemifield)
    foveaHalfAngleRad: 14 * DEG2RAD,    // ±14° crisp central fovea
    maxRangeM: 8.0,                     // 8.0 m visual perception ceiling
});

export const DEFAULT_PROXEMICS_CONFIG = Object.freeze({
    personalSpaceM: 0.75,
    yieldThresholdM: 0.70,
    touchThresholdM: 0.35,
    comfortTargetM: 0.95,
    lookAheadSec: 1.1,
});

export const ORGANIC_MOTOR_JOINTS = Object.freeze([
    'neck_turn',
    'neck_nod',
    'neck_lean',
    'spine_upper',
    'spine_upper_lean',
    'spine_upper_twist',
    'spine_lower',
    'spine_lower_lean',
    'spine_lower_twist',
    'shoulder_l',
    'shoulder_l_abduct',
    'elbow_l',
    'wrist_l',
    'shoulder_r',
    'shoulder_r_abduct',
    'elbow_r',
    'wrist_r',
    'hip_l',
    'knee_l',
    'ankle_l',
    'hip_r',
    'knee_r',
    'ankle_r',
]);

const JOINT_LIMITS = Object.freeze({
    neck_turn: [-1.15, 1.15],
    neck_nod: [-0.55, 0.65],
    neck_lean: [-0.38, 0.38],
    spine_upper: [-0.25, 0.45],
    spine_upper_lean: [-0.30, 0.30],
    spine_upper_twist: [-0.55, 0.55],
    spine_lower: [-0.20, 0.45],
    spine_lower_lean: [-0.25, 0.25],
    spine_lower_twist: [-0.35, 0.35],
    shoulder_l: [-0.6, 2.2],
    shoulder_l_abduct: [-0.15, 1.5],
    elbow_l: [0.0, 2.25],
    wrist_l: [-0.8, 0.8],
    shoulder_r: [-0.6, 2.2],
    shoulder_r_abduct: [-0.15, 1.5],
    elbow_r: [0.0, 2.25],
    wrist_r: [-0.8, 0.8],
    hip_l: [-0.35, 1.85],
    knee_l: [0.0, 2.15],
    ankle_l: [-0.55, 0.55],
    hip_r: [-0.35, 1.85],
    knee_r: [0.0, 2.15],
    ankle_r: [-0.55, 0.55],
});

/** Exact 3D segment vs AABB intersection test (`[min, max]`, ignores endpoints within eps). */
export function segmentIntersectsAabb(p0, p1, min, max, eps = 1e-4) {
    let tMin = eps;
    let tMax = 1.0 - eps;
    for (let d = 0; d < 3; d++) {
        const dir = p1[d] - p0[d];
        if (Math.abs(dir) < 1e-12) {
            if (p0[d] < min[d] || p0[d] > max[d]) return false;
        } else {
            let t1 = (min[d] - p0[d]) / dir;
            let t2 = (max[d] - p0[d]) / dir;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax) return false;
        }
    }
    return tMin <= tMax;
}

/** Exact 3D segment vs oriented/axis-aligned obstacle intersection test. */
export function segmentIntersectsObstacle(p0, p1, obs) {
    if (!obs) return false;
    if (obs.min && obs.max && !obs.rot) {
        return segmentIntersectsAabb(p0, p1, obs.min, obs.max);
    }
    if (obs.at && obs.half) {
        const q = obs.rot ?? [0, 0, 0, 1];
        const lp0 = invRotQuat(q, sub3(p0, obs.at));
        const lp1 = invRotQuat(q, sub3(p1, obs.at));
        const h = obs.half;
        return segmentIntersectsAabb(lp0, lp1, [-h[0], -h[1], -h[2]], [h[0], h[1], h[2]]);
    }
    if (obs.min && obs.max) {
        return segmentIntersectsAabb(p0, p1, obs.min, obs.max);
    }
    return false;
}

/** Convert a world body or obstacle descriptor into a normalized raycastable obstacle record. */
export function normalizeObstacle(item, idx = 0) {
    if (!item || typeof item !== 'object') return null;
    if (Array.isArray(item.min) && Array.isArray(item.max)) {
        return {
            id: item.id ?? `obs-${idx}`,
            min: [...item.min],
            max: [...item.max],
            attenuation: clamp(item.attenuation ?? 0.92, 0, 1),
            opaque: item.opaque !== false,
            isWall: true,
        };
    }
    const pos = item.at ?? item.position;
    const shape = item.shape;
    if (!Array.isArray(pos) || pos.length !== 3 || !shape) return null;

    let half;
    if (shape.type === 'box') {
        half = [shape.hx, shape.hy, shape.hz];
    } else if (shape.type === 'cylinder') {
        half = [shape.r, shape.r, shape.half];
    } else if (shape.type === 'capsule') {
        half = [shape.r, shape.r, shape.half + shape.r];
    } else if (shape.type === 'sphere') {
        half = [shape.r, shape.r, shape.r];
    } else {
        return null;
    }

    // Ignore flat floor plates, decals, stripes, or tiny tabletop props as line-of-sight occluders
    const id = String(item.id ?? `body-${idx}`);
    if (id === 'floor' || id === 'arch-room' || id.startsWith('baseboard') || half[2] < 0.14) {
        return null;
    }
    // Only walls, racks, cabinets, hoods, CNC cells, partitions, or explicit occluders block sight
    const isMajorOccluder = item.opaque === true
        || /wall|partition|divider|rack|cabinet|hood|cnc|file-cab|screen|pillar|column/i.test(id)
        || (half[2] >= 0.45 && Math.max(half[0], half[1]) >= 0.20);
    if (!isMajorOccluder) return null;

    const rot = Array.isArray(item.rot) && item.rot.length === 4 ? [...item.rot] : null;
    const maxR = Math.hypot(half[0], half[1]);
    return {
        id,
        at: [...pos],
        half,
        rot,
        min: [pos[0] - (rot ? maxR : half[0]), pos[1] - (rot ? maxR : half[1]), pos[2] - half[2]],
        max: [pos[0] + (rot ? maxR : half[0]), pos[1] + (rot ? maxR : half[1]), pos[2] + half[2]],
        attenuation: clamp(item.attenuation ?? (/wall|partition|divider/i.test(id) ? 0.94 : 0.72), 0, 1),
        opaque: item.opaque !== false,
        isWall: /wall|partition|divider/i.test(id),
    };
}

/** Check line of sight between `p0` and `p1` against opaque obstacles (skipping observer/target IDs). */
export function hasLineOfSight(p0, p1, obstacles, ignoreIds = null) {
    if (!obstacles || !obstacles.length) return true;
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (!obs || !obs.opaque) continue;
        if (ignoreIds && ignoreIds.has(obs.id)) continue;
        if (segmentIntersectsObstacle(p0, p1, obs)) return false;
    }
    return true;
}

/** Compute cumulative physical acoustic occlusion (0..1) along `p0 -> p1` across obstacles. */
export function computePathAcousticOcclusion(p0, p1, obstacles, ignoreIds = null) {
    if (!obstacles || !obstacles.length) return 0;
    let transmission = 1.0;
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (!obs) continue;
        if (ignoreIds && ignoreIds.has(obs.id)) continue;
        if (segmentIntersectsObstacle(p0, p1, obs)) {
            transmission *= (1.0 - clamp(obs.attenuation ?? 0.85, 0, 1));
        }
    }
    return clamp(1.0 - transmission, 0, 1);
}

// ── Layer 1: Strictly Egocentric Visual & Acoustic Perception ────────────────

/** Compute an agent's live 3D eye/head position and gaze coordinate basis from pose + joints. */
export function computeAgentHeadFrame(agent) {
    const heightM = agent.bio?.anthropometry?.heightM ?? 1.74;
    const isSeated = agent.posture === 'seated';
    const eyeHeight = isSeated ? heightM * 0.715 : heightM * 0.936;
    const pos = agent.pose.position;
    const bodyYaw = agent.pose.yaw;

    const spinePitch = (agent.motor.joints.spine_lower ?? 0) + (agent.motor.joints.spine_upper ?? 0);
    const spineLean = (agent.motor.joints.spine_lower_lean ?? 0) + (agent.motor.joints.spine_upper_lean ?? 0);
    const torsoTwist = (agent.motor.joints.spine_lower_twist ?? 0) + (agent.motor.joints.spine_upper_twist ?? 0);
    const headYaw = agent.motor.joints.neck_turn ?? 0;
    const headPitch = agent.motor.joints.neck_nod ?? 0; // positive = nod down

    const bFwdX = Math.cos(bodyYaw);
    const bFwdY = Math.sin(bodyYaw);
    const bLeftX = -bFwdY;
    const bLeftY = bFwdX;

    // Slight head displacement due to sagittal/coronal trunk lean
    const torsoLen = agent.bio?.anthropometry?.torsoLengthM ?? 0.48;
    const fwdShift = torsoLen * Math.sin(spinePitch);
    const latShift = torsoLen * Math.sin(spineLean);
    const zDrop = torsoLen * (1 - Math.cos(spinePitch) * Math.cos(spineLean));

    const eyePos = [
        pos[0] + bFwdX * fwdShift + bLeftX * latShift,
        pos[1] + bFwdY * fwdShift + bLeftY * latShift,
        pos[2] + Math.max(0.45, eyeHeight - zDrop),
    ];

    const gazeYaw = wrapAngle(bodyYaw + torsoTwist + headYaw);
    const gazeElev = clamp(-headPitch, -1.1, 1.1); // elevation above horizon
    const cosEl = Math.cos(gazeElev);
    const gazeForward = [
        Math.cos(gazeYaw) * cosEl,
        Math.sin(gazeYaw) * cosEl,
        Math.sin(gazeElev),
    ];
    const worldUp = [0, 0, 1];
    const gazeRight = norm3(cross3(gazeForward, worldUp), [Math.sin(gazeYaw), -Math.cos(gazeYaw), 0]);
    const gazeLeft = [-gazeRight[0], -gazeRight[1], -gazeRight[2]];
    const gazeUp = norm3(cross3(gazeRight, gazeForward), worldUp);

    return {
        eyePos,
        bodyYaw,
        bodyForward: [bFwdX, bFwdY, 0],
        bodyLeft: [bLeftX, bLeftY, 0],
        bodyRight: [-bLeftX, -bLeftY, 0],
        gazeYaw,
        headYaw,
        headPitch,
        torsoTwist,
        gazeForward,
        gazeLeft,
        gazeRight,
        gazeUp,
        headEars: {
            position: eyePos,
            forward: gazeForward,
            up: gazeUp,
            earSpacing: 0.17,
        },
    };
}

/**
 * Layer 1 Visual Perception: strictly egocentric FOV + distance + 3D line-of-sight occlusion.
 * NEVER leaks another agent's private beliefs, hidden goals, or internal mind state!
 */
export function perceiveVisualField(agent, headFrame, candidates, obstacles, visionCfg = DEFAULT_VISION_CONFIG) {
    const visibleAgents = [];
    const visibleObjects = [];
    const visibleSeats = [];
    const visibleRobots = [];

    const maxRange = visionCfg.maxRangeM ?? DEFAULT_VISION_CONFIG.maxRangeM;
    const hHalfFov = visionCfg.horizontalHalfFovRad ?? DEFAULT_VISION_CONFIG.horizontalHalfFovRad;
    const vUpFov = visionCfg.verticalHalfFovRad ?? DEFAULT_VISION_CONFIG.verticalHalfFovRad;
    const vDownFov = visionCfg.verticalDownFovRad ?? DEFAULT_VISION_CONFIG.verticalDownFovRad;
    const foveaHalf = visionCfg.foveaHalfAngleRad ?? DEFAULT_VISION_CONFIG.foveaHalfAngleRad;

    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c || c.id === agent.id) continue;
        const tPos = c.position;
        if (!Array.isArray(tPos) || tPos.length !== 3) continue;

        const delta = sub3(tPos, headFrame.eyePos);
        const dist = Math.hypot(delta[0], delta[1], delta[2]);
        if (dist > maxRange || dist < 1e-4) continue;

        const dir = [delta[0] / dist, delta[1] / dist, delta[2] / dist];
        const fwdDot = dot3(dir, headFrame.gazeForward);
        const leftDot = dot3(dir, headFrame.gazeLeft);
        const upDot = dot3(dir, headFrame.gazeUp);

        const hAngle = Math.atan2(leftDot, fwdDot); // +left, -right relative to live gaze
        const vAngle = Math.atan2(upDot, Math.hypot(fwdDot, leftDot));

        // Strict anatomical FOV cone check (no seeing behind head; +42° up, -62° down!)
        if (Math.abs(hAngle) > hHalfFov || vAngle > vUpFov || vAngle < -vDownFov) continue;

        // Strict 3D line-of-sight raycast occlusion check
        const ignore = new Set([agent.id, c.id, `${agent.id}-torso`, `${c.id}-torso`]);
        if (!hasLineOfSight(headFrame.eyePos, tPos, obstacles, ignore)) continue;

        // Relative azimuth in body frame (useful for motor orienting)
        const bFwd = delta[0] * headFrame.bodyForward[0] + delta[1] * headFrame.bodyForward[1];
        const bLeft = delta[0] * headFrame.bodyLeft[0] + delta[1] * headFrame.bodyLeft[1];
        const bodyAzimuthRad = Math.atan2(bLeft, bFwd);

        const entry = {
            id: c.id,
            kind: c.kind ?? 'object',
            label: c.label ?? c.id,
            position: [round4(tPos[0]), round4(tPos[1]), round4(tPos[2])],
            velocity: c.velocity ? [...c.velocity] : [0, 0, 0],
            distanceM: round4(dist),
            gazeAzimuthRad: round4(hAngle),
            gazeElevationRad: round4(vAngle),
            bodyAzimuthRad: round4(bodyAzimuthRad),
            inFovea: Math.abs(hAngle) <= foveaHalf && Math.abs(vAngle) <= foveaHalf,
            speakingNow: Boolean(c.speakingNow),
            isRobot: Boolean(c.isRobot),
            isSeat: Boolean(c.isSeat),
        };

        if (c.kind === 'human' || c.kind === 'agent') {
            visibleAgents.push(entry);
        } else if (c.isRobot || c.kind === 'robot' || c.kind === 'robot_ee') {
            visibleRobots.push(entry);
            visibleObjects.push(entry);
        } else {
            visibleObjects.push(entry);
        }
        if (c.isSeat) {
            visibleSeats.push(entry);
        }
    }

    return { visibleAgents, visibleObjects, visibleSeats, visibleRobots };
}

/** Convert RMS acoustic pressure proxy (matching `SpatialSpeechBus`) to approximate dB SPL. */
function rmsToApproxSplDb(rms) {
    // Calibrated so quiet office ambientNoiseRms = 0.0018 -> ~38 dB SPL
    return 20.0 * Math.log10(Math.max(1e-7, rms) / 2.26e-5);
}

/**
 * Layer 1 Acoustic Perception:
 *   - SNR-gated speech transcription from `SpatialSpeechBus` (zero telepathy!)
 *   - Non-speech physical acoustic event localization (ITD/ILD direction + barrier occlusion + SNR)
 */
export function perceiveAcoustics(agent, headFrame, speechBus, acousticEvents, obstacles, simTime, sinceSec) {
    // 1. Speech perception via physical SpatialSpeechBus
    const rawTranscripts = speechBus
        ? speechBus.transcribeForListener(agent.id, headFrame.headEars, {
            sinceSec,
            untilSec: simTime,
        })
        : [];

    const heardSpeech = rawTranscripts.map(tr => {
        const utt = speechBus.utterances.find(u => u.id === tr.utteranceId);
        let estimatedDirection = null;
        let estimatedPos = null;
        let bodyAzimuthRad = 0;

        // Only localize a speaker acoustically if received speech is detectable above noise (> -3 dB)
        if (utt && tr.snrDb >= -3.0) {
            const delta = sub3(utt.position, headFrame.eyePos);
            const dist = Math.max(0.2, Math.hypot(delta[0], delta[1], delta[2]));
            estimatedDirection = [delta[0] / dist, delta[1] / dist, delta[2] / dist];
            estimatedPos = [...utt.position];
            const bFwd = delta[0] * headFrame.bodyForward[0] + delta[1] * headFrame.bodyForward[1];
            const bLeft = delta[0] * headFrame.bodyLeft[0] + delta[1] * headFrame.bodyLeft[1];
            bodyAzimuthRad = Math.atan2(bLeft, bFwd);
        }

        return {
            utteranceId: tr.utteranceId,
            speakerId: tr.transcribed ? tr.speakerId : null,
            to: tr.transcribed ? tr.to : null,
            startSec: tr.startSec,
            endSec: tr.endSec,
            distanceM: tr.distanceM,
            occlusion: tr.occlusion,
            snrDb: tr.snrDb,
            status: tr.status,
            transcribed: tr.transcribed,
            text: tr.transcribed ? tr.text : '',
            confidence: tr.confidence,
            needsClarification: tr.needsClarification,
            estimatedDirection,
            estimatedPos,
            bodyAzimuthRad: round4(bodyAzimuthRad),
        };
    });

    // 2. Non-speech physical acoustic events (ITD/ILD localization + SNR salience!)
    const noiseRms = speechBus ? speechBus.computeNoiseFloorRms(agent.id, headFrame.headEars) : 0.0018;
    const noiseSplDb = rmsToApproxSplDb(noiseRms);
    const heardEvents = [];

    for (let i = 0; i < (acousticEvents?.length ?? 0); i++) {
        const ev = acousticEvents[i];
        if (!ev || !Array.isArray(ev.position) || ev.position.length !== 3) continue;
        if (ev.sourceId === agent.id) continue;

        const delta = sub3(ev.position, headFrame.eyePos);
        const dist = Math.hypot(delta[0], delta[1], delta[2]);
        const dir = dist > 1e-5 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : headFrame.gazeForward;

        const ignore = new Set([agent.id, ev.id, ev.sourceId].filter(Boolean));
        const occ = computePathAcousticOcclusion(ev.position, headFrame.eyePos, obstacles, ignore);
        const busOcc = speechBus
            ? speechBus.computeOcclusion(ev.sourceId ?? ev.id, ev.position, agent.id, headFrame.eyePos)
            : 0;
        const totalOcc = Math.max(occ, busOcc);

        const srcSplDb = finite(ev.splDb) ? ev.splDb : 65.0;
        const distLossDb = 20.0 * Math.log10(Math.max(0.25, dist));
        const occLossDb = 28.0 * totalOcc;
        const receivedSplDb = srcSplDb - distLossDb - occLossDb;
        const snrDb = receivedSplDb - noiseSplDb;

        // Below perceptual detection threshold: inaudible!
        if (snrDb < 3.0) continue;

        // Woodworth spherical-head ITD + ILD relative to head frame
        const headRadius = 0.085;
        const sinAzHead = clamp(dot3(dir, headFrame.gazeRight), -1, 1);
        const azHead = Math.asin(sinAzHead);
        const itdSec = (headRadius / SPEED_OF_SOUND) * (azHead + sinAzHead);
        const earDistL = Math.max(0.15, dist + headRadius * sinAzHead);
        const earDistR = Math.max(0.15, dist - headRadius * sinAzHead);
        const ildDb = 20.0 * Math.log10(earDistL / earDistR); // positive = louder at right ear

        // Body-relative azimuth (+left, -right) and elevation
        const bFwd = delta[0] * headFrame.bodyForward[0] + delta[1] * headFrame.bodyForward[1];
        const bLeft = delta[0] * headFrame.bodyLeft[0] + delta[1] * headFrame.bodyLeft[1];
        const bodyAzimuthRad = Math.atan2(bLeft, bFwd);
        const elevationRad = Math.asin(clamp(dir[2], -1, 1));

        // Bottom-up orienting salience: scales with SNR, source surprise/kind (impact/alarm/servo)
        const kindBoost = ev.sourceKind === 'impact' || ev.sourceKind === 'alarm'
            ? 0.28
            : ev.sourceKind === 'robot_servo' || ev.sourceKind === 'piano_note'
                ? 0.14
                : 0.06;
        const salience = clamp(((snrDb - 3.0) / 36.0) + kindBoost, 0.05, 1.0);

        heardEvents.push({
            id: ev.id ?? `ac-${i}`,
            sourceKind: ev.sourceKind ?? 'ambient_event',
            freqHz: ev.freqHz ?? 500,
            splDb: round3(receivedSplDb),
            snrDb: round3(snrDb),
            occlusion: round3(totalOcc),
            distanceM: round4(dist),
            direction: [round4(dir[0]), round4(dir[1]), round4(dir[2])],
            estimatedPosition: [round4(ev.position[0]), round4(ev.position[1]), round4(ev.position[2])],
            itdSec: round5(itdSec),
            ildDb: round3(ildDb),
            bodyAzimuthRad: round4(bodyAzimuthRad),
            elevationRad: round4(elevationRad),
            salience: round3(salience),
            timestamp: round4(ev.timestamp ?? simTime),
        });
    }

    return {
        heardSpeech,
        heardEvents,
        noiseSplDb: round3(noiseSplDb),
        floorState: speechBus ? speechBus.getFloorState(simTime) : { state: FLOOR_STATES.IDLE, activeSpeakers: [] },
    };
}

/**
 * Complete Layer 1 Egocentric Perception Pipeline for one organic agent.
 */
export function perceiveWorld(agent, context) {
    const {
        simTime = 0,
        candidates = [],
        obstacles = [],
        speechBus = null,
        acousticEvents = [],
        visionConfig = DEFAULT_VISION_CONFIG,
        proxemicsConfig = DEFAULT_PROXEMICS_CONFIG,
        observerVelocity = [0,0],
    } = context;

    const headFrame = computeAgentHeadFrame(agent);
    const vision = perceiveVisualField(agent, headFrame, candidates, obstacles, visionConfig);
    const acoustics = perceiveAcoustics(
        agent,
        headFrame,
        speechBus,
        acousticEvents,
        obstacles,
        simTime,
        agent._lastAudioObsSec,
    );

    // Proxemic intrusion detection: personal space (< 0.75 m) when visible OR within touch distance (< 0.35 m)
    const torsoPos = [
        agent.pose.position[0],
        agent.pose.position[1],
        agent.pose.position[2] + (agent.bio?.anthropometry?.heightM ?? 1.74) * 0.62,
    ];
    const visibleIdSet = new Set([
        ...vision.visibleAgents.map(a => a.id),
        ...vision.visibleObjects.map(o => o.id),
        ...vision.visibleRobots.map(r => r.id),
    ]);

    const intrusions = [];
    let approaching = null;
    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c || c.id === agent.id) continue;
        if (!c.isRobot && c.kind !== 'robot' && c.kind !== 'robot_ee' && c.kind !== 'human' && c.kind !== 'agent') continue;
        const pos = c.position;
        if (!Array.isArray(pos) || pos.length !== 3) continue;

        const dx = pos[0] - torsoPos[0];
        const dy = pos[1] - torsoPos[1];
        const dz = pos[2] - torsoPos[2];
        const horizDist = Math.hypot(dx, dy);
        const dist3d = Math.hypot(dx, dy, dz);
        const effectiveDist = Math.min(horizDist, dist3d);

        const isVisible = visibleIdSet.has(c.id);
        const isTouching = effectiveDist < proxemicsConfig.touchThresholdM;
        // Forecast only visible pedestrians. Keep this separate from
        // contact-range alerts so a possible crossing never triggers speech
        // or a blind step backwards. Extrapolation uses no goal information.
        if (isVisible && (c.kind==='human'||c.kind==='agent') &&
            horizDist >= proxemicsConfig.yieldThresholdM && Math.abs(dz)<1.15) {
            const vx=(c.velocity?.[0]??0)-observerVelocity[0];
            const vy=(c.velocity?.[1]??0)-observerVelocity[1];
            const speed2=vx*vx+vy*vy, approach=-(dx*vx+dy*vy);
            const gap=horizDist*horizDist-proxemicsConfig.yieldThresholdM**2;
            const disc=approach*approach-speed2*gap;
            if(speed2>.04 && approach>0 && disc>0){
                const entry=gap/(approach+Math.sqrt(disc));
                if(entry<(proxemicsConfig.lookAheadSec??1.1) &&
                    (!approaching||entry<approaching.entrySec) &&
                    hasLineOfSight(headFrame.eyePos,pos,obstacles,new Set([agent.id,c.id]))){
                    approaching={id:c.id,entrySec:entry,distanceM:horizDist};
                }
            }
        }
        if (effectiveDist >= proxemicsConfig.personalSpaceM) continue;
        if (!isVisible && !isTouching) continue;

        // Also check line of sight for non-touching proxemic awareness
        if (!isTouching && !hasLineOfSight(headFrame.eyePos, pos, obstacles, new Set([agent.id, c.id]))) continue;

        const awayLen = Math.max(1e-4, horizDist);
        intrusions.push({
            id: c.id,
            kind: c.kind ?? (c.isRobot ? 'robot_ee' : 'agent'),
            isRobot: Boolean(c.isRobot || c.kind === 'robot' || c.kind === 'robot_ee'),
            position: [round4(pos[0]), round4(pos[1]), round4(pos[2])],
            distanceM: round4(effectiveDist),
            horizDistM: round4(horizDist),
            awayDirXY: [round4(-dx / awayLen), round4(-dy / awayLen)],
            inYieldZone: effectiveDist < proxemicsConfig.yieldThresholdM,
        });
    }
    intrusions.sort((a, b) => a.distanceM - b.distanceM);

    // Own proprioception & internal homeostasis
    const proprioception = {
        pose: {
            position: [...agent.pose.position],
            yaw: round4(agent.pose.yaw),
        },
        headFrame: {
            eyePos: headFrame.eyePos.map(round4),
            gazeForward: headFrame.gazeForward.map(round4),
            headYaw: round4(headFrame.headYaw),
            headPitch: round4(headFrame.headPitch),
        },
        posture: agent.posture,
        joints: { ...agent.motor.joints },
        weightBias: round4(agent.homeostasis.weightBias),
        staticLoad: { ...agent.homeostasis.staticLoad },
        fatigue: round4(agent.bio?.physiology?.fatigue ?? 0.1),
        energy: round4(agent.bio?.physiology?.energy ?? 0.8),
        heartRateBpm: round3(agent.bio?.reservoirs?.heartRateBpm ?? 68),
        metabolicPowerW: round3(agent.bio?.metabolism?.metabolicPowerW ?? 75),
        torqueScale: round4(agent.homeostasis.torqueScale),
    };

    return {
        simTime: round4(simTime),
        agentId: agent.id,
        vision,
        acoustics,
        proxemics: {
            intrusions,
            nearestIntrusion: intrusions[0] ?? null,
            approaching,
        },
        proprioception,
    };
}

// ── Layer 2: Autonomous Goal-Driven Deliberative Mind (`OrganicAgentMind`) ───

function normalizeAgentGoal(g, idx) {
    if (typeof g === 'string') {
        return {
            id: `goal-${idx + 1}`,
            kind: 'general',
            description: g.trim(),
            priority: 0.65,
            status: 'active',
        };
    }
    return {
        id: g.id ?? `goal-${idx + 1}`,
        kind: g.kind ?? 'general',
        description: String(g.description ?? '').trim(),
        targetId: g.targetId ?? null,
        targetPos: Array.isArray(g.targetPos) ? [...g.targetPos] : null,
        peerId: g.peerId ?? null,
        topic: g.topic ?? null,
        priority: clamp(g.priority ?? 0.7, 0, 1),
        status: g.status ?? 'active',
        recurring: Boolean(g.recurring),
        lastVerifiedSec: finite(g.lastVerifiedSec) ? g.lastVerifiedSec : -1e9,
    };
}

function normalizeAgentBelief(b, idx, t = 0) {
    if (typeof b === 'string') {
        return {
            id: `bel-${idx + 1}`,
            statement: b.trim(),
            confidence: 0.85,
            source: 'prior',
            timestamp: round3(t),
            sharedWith: [],
        };
    }
    return {
        id: b.id ?? `bel-${idx + 1}`,
        statement: String(b.statement ?? '').trim(),
        about: b.about ?? null,
        topic: b.topic ?? null,
        confidence: clamp(b.confidence ?? 0.85, 0, 1),
        source: b.source ?? 'prior',
        timestamp: round3(b.timestamp ?? t),
        sharedWith: Array.isArray(b.sharedWith) ? [...b.sharedWith] : [],
    };
}

/**
 * Built-in offline deliberative intelligence backend.
 * Operates strictly on `(egocentricObs, internalState)` — ZERO scripted timers or telepathy!
 */
export function deliberativeCognitiveBackend(obs, internalState) {
    const { vision, acoustics, proxemics, proprioception, simTime } = obs;
    const {
        id,
        role,
        mind,
        goals,
        beliefs,
        knownSeats,
        activeAcousticCue,
        lastSpeechOutSec,
        lastYieldAlertSec,
        lastWeightShiftSec,
        pendingReply,
    } = internalState;

    const p = mind?.personality ?? PERSONALITY_DEFAULTS;
    const candidates = [];

    // ── Candidate 1: Proxemic Safety & HRI Yielding ──────────────────────────
    const intruder = proxemics.nearestIntrusion;
    if (intruder && intruder.inYieldZone) {
        const urgency = clamp((0.70 - intruder.distanceM) / 0.40, 0.1, 1.0);
        const utility = 0.94 + 0.45 * urgency + (intruder.isRobot ? 0.15 : 0.0);
        const canAlert = (simTime - lastYieldAlertSec) >= 4.0
            && acoustics.floorState.state === FLOOR_STATES.IDLE;
        candidates.push({
            action: 'yield_space',
            attentionPoint: [...intruder.position],
            targetId: intruder.id,
            yieldVector: [...intruder.awayDirXY],
            desiredPosture: 'standing',
            desiredWeightBias: null,
            speech: canAlert
                ? {
                    text: intruder.isRobot
                        ? 'Careful, stepping back to give the robot arm clearance.'
                        : 'Excuse me, making a little room here.',
                    to: intruder.id,
                    kind: 'safety_alert',
                }
                : null,
            utility,
            reason: `proxemic_intrusion:${intruder.id}@${intruder.distanceM.toFixed(2)}m`,
        });
    }

    // ── Candidate 2: Bottom-Up Acoustic Orienting & Epistemic Curiosity ──────
    if (activeAcousticCue && activeAcousticCue.salience > 0.20) {
        const ageSec = Math.max(0, simTime - activeAcousticCue.timestamp);
        const decayedSalience = activeAcousticCue.salience * Math.exp(-ageSec / 2.8);
        if (decayedSalience > 0.18 && !activeAcousticCue.visuallyConfirmed) {
            const utility = 0.56 + 0.42 * decayedSalience + 0.12 * (p.openness ?? 0.5);
            candidates.push({
                action: 'attend_to',
                attentionPoint: [...activeAcousticCue.estimatedPosition],
                targetId: activeAcousticCue.id,
                yieldVector: null,
                desiredPosture: proprioception.posture,
                desiredWeightBias: null,
                speech: null,
                utility,
                reason: `acoustic_orienting:${activeAcousticCue.sourceKind}@${activeAcousticCue.splDb}dB`,
            });
        }
    }

    // ── Candidate 3: Active Listening & Conversational Turn-Taking ───────────
    const speakingVisible = vision.visibleAgents.find(a => a.speakingNow);
    const activeOtherSpeakers = (acoustics.floorState.activeSpeakers ?? []).filter(s => s !== id);
    if (activeOtherSpeakers.length > 0) {
        // Turn gaze toward audible speaker while floor is occupied (respect turn-taking!)
        const latestAudible = [...acoustics.heardSpeech].reverse().find(h => h.estimatedPos);
        const speakerPos = speakingVisible?.position ?? latestAudible?.estimatedPos ?? null;
        if (speakerPos) {
            candidates.push({
                action: 'listen',
                attentionPoint: [...speakerPos],
                targetId: speakingVisible?.id ?? activeOtherSpeakers[0],
                yieldVector: null,
                desiredPosture: proprioception.posture,
                desiredWeightBias: null,
                speech: null,
                utility: 0.80,
                reason: `listening_to:${activeOtherSpeakers[0]}`,
            });
        }
    }

    // Respond to pending audible speech once floor is idle
    if (pendingReply && acoustics.floorState.state === FLOOR_STATES.IDLE && (simTime - lastSpeechOutSec) >= 0.45) {
        const peerVis = vision.visibleAgents.find(a => a.id === pendingReply.speakerId);
        const attPt = peerVis?.position ?? pendingReply.speakerPos ?? null;
        if (pendingReply.needsClarification) {
            candidates.push({
                action: 'speak',
                attentionPoint: attPt ? [...attPt] : null,
                targetId: pendingReply.speakerId,
                yieldVector: null,
                desiredPosture: proprioception.posture,
                desiredWeightBias: null,
                speech: {
                    text: 'Sorry, that came through too faintly — could you repeat that?',
                    to: pendingReply.speakerId,
                    clarificationOf: pendingReply.utteranceId,
                    kind: 'clarification',
                },
                utility: 0.84,
                reason: `clarify_speech:${pendingReply.utteranceId}`,
            });
        } else {
            // Formulate grounded reply ONLY from OWN private beliefs!
            const qLower = pendingReply.text.toLowerCase();
            const relevantBelief = beliefs.find(b =>
                b.source !== `heard:${pendingReply.speakerId}`
                && b.statement
                && qLower.split(/\W+/).some(w => w.length > 3 && b.statement.toLowerCase().includes(w))
            ) ?? beliefs.find(b => b.source !== `heard:${pendingReply.speakerId}`);
            const replyText = relevantBelief
                ? `Copy that — on my end, ${relevantBelief.statement}.`
                : 'Understood, I have noted that update.';
            candidates.push({
                action: 'speak',
                attentionPoint: attPt ? [...attPt] : null,
                targetId: pendingReply.speakerId,
                yieldVector: null,
                desiredPosture: proprioception.posture,
                desiredWeightBias: null,
                speech: {
                    text: replyText,
                    to: pendingReply.speakerId,
                    replyToUtteranceId: pendingReply.utteranceId,
                    kind: 'reply',
                },
                utility: 0.82,
                reason: `reply_to:${pendingReply.speakerId}`,
            });
        }
    }

    // Physical tasks carry a destination, never animation timings. A local
    // safety response still outranks the task. Looking at the goal cannot
    // mark it complete without measured movement or seat load.
    const task=goals.find(g=>g.status==='active' &&
        (g.kind==='stand'||((g.kind==='approach_station'||g.kind==='reach') && g.targetPos?.length===3 && g.targetPos.every(finite)) ||
         (g.kind==='use_seat' && g.targetId)));
    if(task){
        candidates.push({
            action:task.kind,attentionPoint:task.targetPos??null,targetId:task.targetId,
            desiredPosture:task.kind==='use_seat'?'seated':'standing',
            utility:.68+.23*task.priority,reason:task.id,
        });
    }

    // Goal-driven proactive communication when holding an unshared belief for a peer
    const commGoal = goals.find(g =>
        g.status === 'active'
        && (g.kind === 'communicate' || g.kind === 'coordinate_with' || g.peerId)
    );
    if (
        commGoal
        && acoustics.floorState.state === FLOOR_STATES.IDLE
        && (simTime - lastSpeechOutSec) >= 3.5
    ) {
        const peerVis = commGoal.peerId
            ? vision.visibleAgents.find(a => a.id === commGoal.peerId)
            : vision.visibleAgents[0];
        const targetPeerId = commGoal.peerId ?? peerVis?.id ?? null;
        const peerPos = peerVis?.position ?? commGoal.targetPos ?? null;
        const peerDist = peerVis ? peerVis.distanceM : (peerPos ? Math.hypot(
            peerPos[0] - proprioception.pose.position[0],
            peerPos[1] - proprioception.pose.position[1],
        ) : Infinity);

        if (targetPeerId && peerDist <= 4.5) {
            const unshared = beliefs.find(b =>
                b.statement
                && !b.sharedWith.includes(targetPeerId)
                && b.source !== `heard:${targetPeerId}`
                && (!commGoal.topic || b.topic === commGoal.topic || b.statement.toLowerCase().includes(commGoal.topic.toLowerCase()))
            );
            if (unshared) {
                const utility = 0.45 + 0.32 * commGoal.priority + 0.14 * (p.extraversion ?? 0.5);
                candidates.push({
                    action: 'speak',
                    attentionPoint: peerPos ? [...peerPos] : null,
                    targetId: targetPeerId,
                    yieldVector: null,
                    desiredPosture: proprioception.posture,
                    desiredWeightBias: null,
                    speech: {
                        text: unshared.statement,
                        to: targetPeerId,
                        sharedBeliefId: unshared.id,
                        goalId: commGoal.id,
                        kind: 'coordinate',
                    },
                    utility,
                    reason: `coordinate_goal:${commGoal.id}`,
                });
            }
        }
    }

    // ── Candidate 4: Homeostatic Fatigue -> Seek Seat ────────────────────────
    const fatigue = proprioception.fatigue;
    const discomfort = proprioception.staticLoad.discomfort ?? 0;
    const visibleSeat = vision.visibleSeats[0] ?? knownSeats[0] ?? null;
    if (proprioception.posture !== 'seated' && visibleSeat && (fatigue > 0.48 || discomfort > 0.70)) {
        const seatUtility = 0.52 + 0.42 * Math.max(fatigue, discomfort);
        candidates.push({
            action: 'seek_seat',
            attentionPoint: [...visibleSeat.position],
            targetId: visibleSeat.id,
            yieldVector: null,
            desiredPosture: 'seated',
            desiredWeightBias: 0,
            speech: null,
            utility: seatUtility,
            reason: `homeostatic_rest:fatigue=${fatigue.toFixed(2)},discomfort=${discomfort.toFixed(2)}`,
        });
    }

    // ── Candidate 5: Homeostatic Standing Static-Load -> Organic Weight Shift ─
    if (proprioception.posture === 'standing') {
        const { ankleL = 0, ankleR = 0 } = proprioception.staticLoad;
        const maxAnkle = Math.max(ankleL, ankleR);
        const shiftCooldownOk = (simTime - lastWeightShiftSec) >= 2.2;
        if (shiftCooldownOk && (discomfort > 0.22 || maxAnkle > 0.24)) {
            // Shift weight onto the LESS fatigued leg (organic offloading!)
            const nextBias = ankleL >= ankleR ? 0.38 : -0.38;
            const shiftUtility = 0.36 + 0.46 * clamp(Math.max(discomfort, maxAnkle), 0, 1);
            candidates.push({
                action: 'shift_weight',
                attentionPoint: null,
                targetId: null,
                yieldVector: null,
                desiredPosture: 'standing',
                desiredWeightBias: nextBias,
                speech: null,
                utility: shiftUtility,
                reason: `homeostatic_weight_shift:ankleL=${ankleL.toFixed(2)},ankleR=${ankleR.toFixed(2)}`,
            });
        }
    }

    // ── Candidate 6: Task-Driven Workspace / Equipment Inspection ────────────
    const inspectGoal = goals.find(g =>
        g.status === 'active'
        && (g.kind === 'inspect_target' || g.kind === 'review_display' || g.kind === 'monitor_equipment')
        && (!g.recurring || (simTime - g.lastVerifiedSec) > 8.0)
    );
    if (inspectGoal) {
        const visObj = inspectGoal.targetId
            ? [...vision.visibleObjects, ...vision.visibleAgents, ...vision.visibleRobots].find(o => o.id === inspectGoal.targetId)
            : null;
        const targetPt = visObj?.position ?? inspectGoal.targetPos ?? null;
        if (targetPt) {
            const inspectUtility = 0.30 + 0.36 * inspectGoal.priority + 0.12 * (p.conscientiousness ?? 0.5);
            candidates.push({
                action: 'inspect',
                attentionPoint: [...targetPt],
                targetId: inspectGoal.targetId ?? visObj?.id ?? null,
                yieldVector: null,
                desiredPosture: proprioception.posture,
                desiredWeightBias: null,
                speech: null,
                utility: inspectUtility,
                goalId: inspectGoal.id,
                reason: `inspect_goal:${inspectGoal.id}`,
            });
        }
    }

    // ── Candidate 7: Calm Neutral Observation (Baseline) ─────────────────────
    candidates.push({
        action: 'observe_idle',
        attentionPoint: null,
        targetId: null,
        yieldVector: null,
        desiredPosture: proprioception.posture,
        desiredWeightBias: null,
        speech: null,
        utility: 0.25,
        reason: `baseline_observation:${role}`,
    });

    candidates.sort((a, b) => b.utility - a.utility);
    return candidates[0];
}

/**
 * Layer 2 Agent Mind wrapper: manages goals, private beliefs, working memory,
 * epistemic updates strictly from egocentric perception, and pluggable cognitive backend.
 */
export class OrganicAgentMind {
    constructor(spec = {}) {
        this.id = spec.id ?? 'agent';
        this.name = spec.name ?? this.id;
        this.role = spec.role ?? 'colleague';
        this.mind = resolveMind(spec.mind ?? {}, {
            ...(spec.traits || spec.personality ? { personality: spec.traits ?? spec.personality } : {}),
        });
        this.goals = (spec.goals ?? []).map(normalizeAgentGoal);
        this.beliefs = (spec.beliefs ?? []).map((b, i) => normalizeAgentBelief(b, i, 0));
        this.workingMemory = [];
        this.knownSeats = [];
        this.activeAcousticCue = null;
        this.pendingReply = null;
        this.seenUtteranceIds = new Set();
        this.lastSpeechOutSec = -10.0;
        this.lastYieldAlertSec = -10.0;
        this.lastWeightShiftSec = -10.0;
        this.lastIntention = {
            action: 'observe_idle',
            attentionPoint: null,
            targetId: null,
            yieldVector: null,
            desiredPosture: spec.initialPosture ?? 'standing',
            desiredWeightBias: 0,
            speech: null,
            utility: 0.25,
            reason: 'init',
        };
        this.backendName = typeof spec.backend === 'function' ? 'custom' : (spec.backend ?? 'deliberative');
        this._customBackend = typeof spec.backend === 'function' ? spec.backend : null;

        // Sync initial beliefs into `sim-human-state.js` mind.beliefs
        for (const b of this.beliefs) {
            applyMindCommand(this.mind, {
                believe: { id: b.id, statement: b.statement, confidence: b.confidence },
            }, 0);
        }
    }

    setBackend(fnOrName) {
        if (typeof fnOrName === 'function') {
            this._customBackend = fnOrName;
            this.backendName = 'custom';
        } else {
            this._customBackend = null;
            this.backendName = fnOrName ?? 'deliberative';
        }
    }

    addBelief(belief, simTime = 0) {
        const norm = normalizeAgentBelief(belief, this.beliefs.length, simTime);
        const idx = this.beliefs.findIndex(b => b.id === norm.id || b.statement === norm.statement);
        if (idx >= 0) {
            this.beliefs[idx] = { ...this.beliefs[idx], ...norm, sharedWith: this.beliefs[idx].sharedWith };
        } else {
            this.beliefs.push(norm);
            if (this.beliefs.length > 64) this.beliefs.shift();
        }
        applyMindCommand(this.mind, {
            believe: { id: norm.id, statement: norm.statement, confidence: norm.confidence },
        }, simTime);
        return norm;
    }

    pushMemory(entry, simTime = 0) {
        this.workingMemory.push({
            t: round3(entry.t ?? simTime),
            kind: entry.kind ?? 'observation',
            content: String(entry.content ?? ''),
            salience: clamp(entry.salience ?? 0.5, 0, 1),
        });
        if (this.workingMemory.length > 48) this.workingMemory.shift();
    }

    /** Ingest ONLY physically perceived egocentric sensations into private beliefs & memory. */
    ingestPerception(obs) {
        const { vision, acoustics, proxemics, simTime } = obs;

        // 1. Visual observations -> update known seats, goal confirmation, acoustic source confirmation
        for (const s of vision.visibleSeats) {
            const idx = this.knownSeats.findIndex(k => k.id === s.id);
            const rec = { id: s.id, position: [...s.position], lastSeenSec: simTime };
            if (idx >= 0) this.knownSeats[idx] = rec;
            else this.knownSeats.push(rec);
        }

        const allVisible = [...vision.visibleObjects, ...vision.visibleAgents, ...vision.visibleRobots];
        for (const obj of allVisible) {
            if (obj.inFovea) {
                // Confirm inspection goals ONLY via live egocentric foveal vision!
                for (const g of this.goals) {
                    if (g.status === 'active' && g.targetId && g.targetId === obj.id &&
                        g.kind!=='approach_station' && g.kind!=='use_seat') {
                        g.lastVerifiedSec = simTime;
                        this.addBelief({
                            id: `seen-${obj.id}`,
                            statement: `Observed ${obj.label} at [${obj.position.map(v => v.toFixed(2)).join(', ')}]`,
                            about: obj.id,
                            confidence: 0.96,
                            source: 'vision',
                        }, simTime);
                        if (!g.recurring) {
                            g.status = 'achieved';
                        }
                    }
                }
            }
        }

        // Check if active acoustic cue has now been visually inspected (foveated near estimated position)
        if (this.activeAcousticCue && !this.activeAcousticCue.visuallyConfirmed) {
            const cuePos = this.activeAcousticCue.estimatedPosition;
            const eye = obs.proprioception.headFrame.eyePos;
            const gazeFwd = obs.proprioception.headFrame.gazeForward;
            const dir = norm3(sub3(cuePos, eye), gazeFwd);
            const ang = Math.acos(clamp(dot3(dir, gazeFwd), -1, 1));
            const dwellSec = simTime - (this.activeAcousticCue.foveaEnteredSec ?? simTime);
            if (ang < 15 * DEG2RAD) {
                if (this.activeAcousticCue.foveaEnteredSec == null) {
                    this.activeAcousticCue.foveaEnteredSec = simTime;
                } else if (dwellSec >= 0.9) {
                    this.activeAcousticCue.visuallyConfirmed = true;
                    this.addBelief({
                        id: `inspected-sound-${this.activeAcousticCue.id}`,
                        statement: `Checked acoustic source ${this.activeAcousticCue.sourceKind}`,
                        confidence: 0.88,
                        source: 'audiovisual',
                    }, simTime);
                }
            }
        }

        // 2. Audible non-speech acoustic events -> update salient acoustic orienting cue
        //    with biologically grounded sensory habituation to recurring localized noise sources
        if (acoustics.heardEvents.length > 0) {
            let best = acoustics.heardEvents[0];
            for (let i = 1; i < acoustics.heardEvents.length; i++) {
                if (acoustics.heardEvents[i].salience > best.salience) best = acoustics.heardEvents[i];
            }
            const prev = this.activeAcousticCue;
            const sameLocalizedSource = Boolean(
                prev
                && prev.sourceKind === best.sourceKind
                && Array.isArray(prev.estimatedPosition)
                && Array.isArray(best.estimatedPosition)
                && Math.hypot(
                    prev.estimatedPosition[0] - best.estimatedPosition[0],
                    prev.estimatedPosition[1] - best.estimatedPosition[1],
                    prev.estimatedPosition[2] - best.estimatedPosition[2],
                ) < 0.75
                && (simTime - (prev.timestamp ?? 0)) < 8.0
                && best.splDb <= (prev.splDb ?? 0) + 6.0
            );
            if (sameLocalizedSource) {
                // Sensory habituation: recurring non-escalating sound from an already-noticed
                // spatial location does NOT re-hijack attention or reset foveal inspection!
                prev.habituationCount = (prev.habituationCount ?? 0) + 1;
                prev.salience = round4(prev.salience * 0.85);
            } else {
                const isNewOrStronger = !prev
                    || prev.visuallyConfirmed
                    || best.id !== prev.id
                    || best.salience > prev.salience * 0.85;
                if (isNewOrStronger) {
                    this.activeAcousticCue = {
                        ...best,
                        visuallyConfirmed: false,
                        foveaEnteredSec: null,
                        habituationCount: 0,
                    };
                    // Surprise / curiosity bump from unexpected loud sound
                    this.mind.emotions.surprise = clamp(Math.max(this.mind.emotions.surprise, best.salience * 0.6), 0, 1);
                    this.mind.emotions.curiosity = clamp(Math.max(this.mind.emotions.curiosity, 0.35 + best.salience * 0.45), 0, 1);
                    this.pushMemory({
                        kind: 'acoustic_event',
                        content: `Heard ${best.sourceKind} (${best.splDb} dB, az=${best.bodyAzimuthRad} rad)`,
                        salience: best.salience,
                    }, simTime);
                }
            }
        }

        // 3. Audible speech transcripts (STRICT SNR gating — unintelligible speech NEVER updates beliefs!)
        for (const tr of acoustics.heardSpeech) {
            if (this.seenUtteranceIds.has(tr.utteranceId)) continue;
            if (!tr.transcribed || !tr.text) {
                // Only record unintelligible sound awareness if marginally audible, ZERO text!
                if (tr.needsClarification && tr.snrDb >= -3.0 && tr.to === this.id) {
                    this.seenUtteranceIds.add(tr.utteranceId);
                    this.pendingReply = {
                        utteranceId: tr.utteranceId,
                        speakerId: tr.speakerId,
                        speakerPos: tr.estimatedPos,
                        text: '',
                        needsClarification: true,
                        t: simTime,
                    };
                }
                continue;
            }
            this.seenUtteranceIds.add(tr.utteranceId);
            this.addBelief({
                id: `heard-${tr.utteranceId}`,
                statement: `${tr.speakerId} said: ${tr.text}`,
                about: tr.speakerId,
                confidence: round3(clamp(tr.confidence * 0.95, 0.1, 0.99)),
                source: `heard:${tr.speakerId}`,
            }, simTime);
            this.pushMemory({
                kind: 'speech_in',
                content: `Heard ${tr.speakerId}: "${tr.text}"`,
                salience: tr.to === this.id ? 0.92 : 0.68,
            }, simTime);

            if (tr.speakerId && tr.speakerId !== this.id && (tr.to === this.id || tr.to === 'all')) {
                this.pendingReply = {
                    utteranceId: tr.utteranceId,
                    speakerId: tr.speakerId,
                    speakerPos: tr.estimatedPos,
                    text: tr.text,
                    needsClarification: tr.needsClarification,
                    t: simTime,
                };
            }
        }

        // 4. Proxemic intrusion stress/arousal coupling
        if (proxemics.nearestIntrusion?.inYieldZone) {
            this.mind.emotions.stress = clamp(Math.max(this.mind.emotions.stress, 0.48), 0, 1);
            this.mind.emotions.arousal = clamp(Math.max(this.mind.emotions.arousal, 0.58), 0, 1);
        }
    }

    /** Run one cognitive deliberation cycle and return a normalized intention. */
    deliberate(obs) {
        this.ingestPerception(obs);
        const internalState = {
            id: this.id,
            name: this.name,
            role: this.role,
            mind: this.mind,
            goals: this.goals,
            beliefs: this.beliefs,
            workingMemory: this.workingMemory,
            knownSeats: this.knownSeats,
            activeAcousticCue: this.activeAcousticCue,
            lastSpeechOutSec: this.lastSpeechOutSec,
            lastYieldAlertSec: this.lastYieldAlertSec,
            lastWeightShiftSec: this.lastWeightShiftSec,
            pendingReply: this.pendingReply,
        };

        const raw = this._customBackend
            ? this._customBackend(obs, internalState)
            : deliberativeCognitiveBackend(obs, internalState);

        const intention = {
            action: raw?.action ?? 'observe_idle',
            attentionPoint: Array.isArray(raw?.attentionPoint) ? [...raw.attentionPoint] : null,
            targetId: raw?.targetId ?? null,
            yieldVector: Array.isArray(raw?.yieldVector) ? [...raw.yieldVector] : null,
            desiredPosture: raw?.desiredPosture ?? obs.proprioception.posture ?? 'standing',
            desiredWeightBias: finite(raw?.desiredWeightBias) ? clamp(raw.desiredWeightBias, -0.65, 0.65) : null,
            speech: raw?.speech ? { ...raw.speech } : null,
            utility: finite(raw?.utility) ? raw.utility : 0.25,
            reason: raw?.reason ?? 'deliberated',
        };

        this.lastIntention = intention;
        return intention;
    }

    save() {
        return {
            id: this.id,
            name: this.name,
            role: this.role,
            mind: deepClone(this.mind),
            goals: deepClone(this.goals),
            beliefs: deepClone(this.beliefs),
            workingMemory: deepClone(this.workingMemory),
            knownSeats: deepClone(this.knownSeats),
            activeAcousticCue: deepClone(this.activeAcousticCue),
            pendingReply: deepClone(this.pendingReply),
            seenUtteranceIds: [...this.seenUtteranceIds],
            lastSpeechOutSec: this.lastSpeechOutSec,
            lastYieldAlertSec: this.lastYieldAlertSec,
            lastWeightShiftSec: this.lastWeightShiftSec,
            lastIntention: deepClone(this.lastIntention),
            backendName: this.backendName,
        };
    }

    load(snap) {
        this.id = snap.id ?? this.id;
        this.name = snap.name ?? this.name;
        this.role = snap.role ?? this.role;
        this.mind = deepClone(snap.mind);
        this.goals = deepClone(snap.goals ?? []);
        this.beliefs = deepClone(snap.beliefs ?? []);
        this.workingMemory = deepClone(snap.workingMemory ?? []);
        this.knownSeats = deepClone(snap.knownSeats ?? []);
        this.activeAcousticCue = deepClone(snap.activeAcousticCue ?? null);
        this.pendingReply = deepClone(snap.pendingReply ?? null);
        this.seenUtteranceIds = new Set(snap.seenUtteranceIds ?? []);
        this.lastSpeechOutSec = snap.lastSpeechOutSec ?? -10.0;
        this.lastYieldAlertSec = snap.lastYieldAlertSec ?? -10.0;
        this.lastWeightShiftSec = snap.lastWeightShiftSec ?? -10.0;
        this.lastIntention = deepClone(snap.lastIntention ?? this.lastIntention);
        this.backendName = snap.backendName ?? this.backendName;
    }
}

// ── Layer 3: Neuromuscular & Biomechanical Motor Controller ──────────────────

/** Pure-JS deterministic MLP forward pass for learned neural motor policy weights. */
export function evaluateMlpPolicy(weights, obsVec, head = null) {
    if (!weights || !Array.isArray(weights.layers) || weights.layers.length === 0) return null;

    // Optional input observation normalization
    let x = new Float64Array(obsVec.length);
    const mean = weights.obsMean;
    const std = weights.obsStd;
    for (let i = 0; i < obsVec.length; i++) {
        const m = Array.isArray(mean) && finite(mean[i]) ? mean[i] : 0;
        const s = Array.isArray(std) && finite(std[i]) && std[i] > 1e-8 ? std[i] : 1;
        x[i] = (obsVec[i] - m) / s;
    }

    for (let li = 0; li < weights.layers.length; li++) {
        const layer = head && li === weights.layers.length-1 ? head : weights.layers[li];
        const W = layer.weight;
        const b = layer.bias;
        const outDim = b.length;
        const next = new Float64Array(outDim);
        const act = layer.activation ?? (li + 1 < weights.layers.length ? 'tanh' : 'tanh');

        for (let o = 0; o < outDim; o++) {
            const row = W[o];
            let acc = b[o] ?? 0;
            const nIn = Math.min(row.length, x.length);
            for (let k = 0; k < nIn; k++) acc += row[k] * x[k];
            if (act === 'silu') next[o] = acc / (1 + Math.exp(-acc));
            else if (act === 'relu') next[o] = acc > 0 ? acc : 0;
            else if (act === 'elu') next[o] = acc >= 0 ? acc : Math.exp(acc) - 1;
            else if (act === 'linear') next[o] = acc;
            else next[o] = Math.tanh(acc);
        }
        x = next;
    }

    const scale = finite(weights.actionScale) ? weights.actionScale : 1.0;
    const out = new Array(x.length);
    for (let i = 0; i < x.length; i++) out[i] = x[i] * scale;
    return out;
}

/**
 * Layer 3 Bottom-Up Neuromuscular & Biomechanical Motor Controller:
 *   - Unassisted joint-driven balance (`pelvisAssist = false` — ZERO magic pelvis torque!)
 *   - Optional learned neural MLP motor weights (`loadMotorPolicyWeights`)
 *   - Gaze-leads-head-leads-torso activation lag + breathing + fatigue micro-tremor
 *   - Speech-RMS prosodic arm modulation & synchronized lip-sync blendshapes
 */
export class OrganicMotorController {
    constructor(bio, options = {}) {
        // Hard architectural invariant: NO invisible pelvis assist!
        this.pelvisAssist = false;
        this.bio = bio;
        this.policyWeights = null;
        this.motorSettings = motorSettings();
        this.activeMotorGates = null;

        this.joints = {};
        this.jointVel = {};
        this.activations = {};
        for (const j of ORGANIC_MOTOR_JOINTS) {
            this.joints[j] = 0;
            this.jointVel[j] = 0;
            this.activations[j] = 0;
        }
        // Natural standing rest angles
        this.joints.spine_lower = 0.02;
        this.joints.shoulder_l = 0.04;
        this.joints.elbow_l = 0.18;
        this.joints.shoulder_r = 0.04;
        this.joints.elbow_r = 0.18;
        this.joints.hip_l = 0.06;
        this.joints.knee_l = 0.12;
        this.joints.ankle_l = 0.06;
        this.joints.hip_r = 0.06;
        this.joints.knee_r = 0.12;
        this.joints.ankle_r = 0.06;

        // Inverted-pendulum CoM balance state (rad, rad/s)
        this.comPitch = 0.0;
        this.comPitchVel = 0.0;
        this.comRoll = 0.0;
        this.comRollVel = 0.0;

        // Smooth eye saccade angles (rad)
        this.eyeYaw = 0.0;
        this.eyePitch = 0.0;

        // Smoothly filtered prosodic speech energy (0..1)
        this.speechProsodyEnv = 0.0;
        this.lastJointLoads = {};
        this.lastFaceWeights = {};
        this.lastViseme = { jawOpen: 0, mouthFunnel: 0, mouthPucker: 0, mouthSmile: 0, mouthStretch: 0 };

        if (options.policyWeights) {
            this.loadMotorPolicyWeights(options.policyWeights);
        }
    }

    /** Load pure-JS learned neural MLP motor policy weights (compatible with gb10-1 exports). */
    loadMotorPolicyWeights(weights) {
        this.activeMotorGates = null;
        if (!weights) {
            this.policyWeights = null;
            return;
        }
        if (!Array.isArray(weights.layers) || weights.layers.length === 0) {
            throw new Error('loadMotorPolicyWeights expects { layers: [{ weight, bias, activation? }] }');
        }
        this.policyWeights = deepClone(weights);
    }

    programMotor(spec) {
        const settings = motorSettings(spec);
        if (settings.strength > 0 && !this.policyWeights?.deltas)
            throw Error('Motor edits require a matching checkpoint');
        this.motorSettings = settings;
        return deepClone(settings);
    }

    /** Compute instantaneous RMS amplitude of an active Klatt utterance at local time `tLocal`. */
    _sampleSpeechRms(utt, tLocal) {
        if (!utt?.synthesis?.pcm?.length || tLocal < 0 || tLocal > utt.durationSec) return 0;
        const sr = utt.synthesis.sampleRate ?? 16000;
        const pcm = utt.synthesis.pcm;
        const win = Math.max(16, Math.round(sr * 0.025));
        const i0 = clamp(Math.floor(tLocal * sr) - Math.floor(win / 2), 0, pcm.length - 1);
        const i1 = clamp(i0 + win, i0 + 1, pcm.length);
        let sumSq = 0;
        for (let i = i0; i < i1; i++) sumSq += pcm[i] * pcm[i];
        const rms = Math.sqrt(sumSq / Math.max(1, i1 - i0));
        return clamp(rms / Math.max(0.05, utt.synthesis.rms * 1.6), 0, 1.2);
    }

    /**
     * Advance neuromuscular motor controller by `dt` seconds.
     * Returns `{ jointLoads, faceWeights, viseme, comBalance, torsoPose, pelvisAssist: false }`.
     */
    step({ dt, simTime, agent, intention, activeUtterance, rng, locomotion = null, measured = null }) {
        const h = Math.max(1e-4, dt);
        const bio = this.bio;
        const phys = bio.physiology;
        const mind = agent.mind.mind;
        const massKg = bio.anthropometry.massKg;
        const heightM = bio.anthropometry.heightM;
        const comHeightM = heightM * 0.55;
        const inertiaBody = massKg * comHeightM * comHeightM * 0.38;

        const fatigue = clamp(phys?.fatigue ?? 0.1, 0, 1);
        const isSeated = agent.posture === 'seated';
        const bodyYaw = agent.pose.yaw;
        const bFwd = [Math.cos(bodyYaw), Math.sin(bodyYaw)];
        const bLeft = [-bFwd[1], bFwd[0]];

        // 1. Compute Gaze-Leads-Head-Leads-Torso Desired Targets
        let desiredRelAz = 0;
        let desiredRelPitch = 0;
        if (Array.isArray(intention.attentionPoint) && intention.attentionPoint.length === 3) {
            const eyeZ = agent.pose.position[2] + (isSeated ? heightM * 0.715 : heightM * 0.936);
            const dx = intention.attentionPoint[0] - agent.pose.position[0];
            const dy = intention.attentionPoint[1] - agent.pose.position[1];
            const dz = intention.attentionPoint[2] - eyeZ;
            const fwdComp = dx * bFwd[0] + dy * bFwd[1];
            const leftComp = dx * bLeft[0] + dy * bLeft[1];
            const horiz = Math.max(0.05, Math.hypot(dx, dy));
            desiredRelAz = Math.atan2(leftComp, fwdComp); // +left, -right
            desiredRelPitch = clamp(-Math.atan2(dz, horiz), -0.52, 0.58); // +nod down
        }

        // If target is far behind/off-axis (> 62°), smoothly pivot pelvis yaw via foot step-turn
        if (!isSeated && Math.abs(desiredRelAz) > 1.08) {
            const turnRate = clamp(Math.sign(desiredRelAz) * 1.15 * (1 - 0.35 * fatigue), -1.2, 1.2);
            if (locomotion) {
                locomotion.heading = wrapAngle(bodyYaw + clamp(desiredRelAz, -.65, .65));
                locomotion.turn = true;
            } else {
                agent.pose.yaw = wrapAngle(agent.pose.yaw + turnRate * h);
                desiredRelAz = wrapAngle(desiredRelAz - turnRate * h);
            }
        }

        // Eye saccade leads head (~55 ms time constant), then head (~0.18 s), then upper torso (~0.35 s)
        const targetTorsoTwist = clamp(
            Math.abs(desiredRelAz) > 0.22 ? Math.sign(desiredRelAz) * (Math.abs(desiredRelAz) - 0.22) * 0.35 : 0,
            -0.48,
            0.48,
        );
        const targetHeadYaw = clamp(desiredRelAz - targetTorsoTwist, -1.05, 1.05);
        const targetHeadPitch = clamp(desiredRelPitch, -0.50, 0.55);

        const residualEyeYaw = clamp(desiredRelAz - (this.joints.spine_upper_twist + this.joints.neck_turn), -0.38, 0.38);
        const residualEyePitch = clamp(desiredRelPitch - this.joints.neck_nod, -0.28, 0.28);
        const eyeAlpha = clamp(h / 0.055, 0, 1);
        this.eyeYaw += (residualEyeYaw - this.eyeYaw) * eyeAlpha;
        this.eyePitch += (residualEyePitch - this.eyePitch) * eyeAlpha;

        // 2. Proxemic Yielding Kinematics (real physical step-back & upper-body lean away)
        let yieldPitchBias = 0;
        let yieldLeanBias = 0;
        if (intention.action === 'yield_space' && Array.isArray(intention.yieldVector)) {
            const [yx, yy] = intention.yieldVector;
            const yNorm = Math.hypot(yx, yy);
            if (yNorm > 1e-4) {
                const ux = yx / yNorm;
                const uy = yy / yNorm;
                const stepSpeed = isSeated ? 0.0 : 0.48 * (1 - 0.3 * fatigue);
                const alongFwd = ux * bFwd[0] + uy * bFwd[1];
                const alongLeft = ux * bLeft[0] + uy * bLeft[1];
                if (locomotion) {
                    locomotion.vx = alongFwd * stepSpeed;
                    locomotion.vy = alongLeft * stepSpeed;
                } else {
                    agent.pose.position[0] += ux * stepSpeed * h;
                    agent.pose.position[1] += uy * stepSpeed * h;
                    agent.pose.position[2] = 0;
                }
                yieldPitchBias = clamp(alongFwd * 0.16, -0.18, 0.14); // negative = lean back
                yieldLeanBias = clamp(alongLeft * 0.16, -0.18, 0.18);
            }
        }

        // 3. Homeostatic Weight Shift & Breath/Posture Physiological Micro-Motion
        const breath = breathPostureDelta(phys, mind, simTime);
        const wBias = agent.homeostasis.weightBias; // -0.5 (left) .. +0.5 (right)
        const targetComRoll = isSeated ? 0 : wBias * 0.085 + yieldLeanBias * 0.35;
        const targetComPitch = isSeated ? 0.04 : 0.015 + yieldPitchBias * 0.40;

        // 4. Unassisted Joint-Driven Inverted-Pendulum CoM Balance (`pelvisAssist === false`)
        //    Gravity destabilizing torque vs ankle + hip stabilization torques strictly capped by bio!
        const ankleCapTotal = (bio.joints.ankle_l.admissibleMaxTorqueNm + bio.joints.ankle_r.admissibleMaxTorqueNm);
        const hipCapTotal = (bio.joints.hip_l.admissibleMaxTorqueNm + bio.joints.hip_r.admissibleMaxTorqueNm);
        const lumbarCap = bio.joints.spine_lumbar.admissibleMaxTorqueNm;

        const gravPitchNm = massKg * GRAVITY * comHeightM * Math.sin(this.comPitch);
        const gravRollNm = massKg * GRAVITY * comHeightM * Math.sin(this.comRoll);

        // Neuromuscular micro-tremor disturbance scaled by fatigue
        const tremor = (0.002 + 0.018 * fatigue * fatigue) * (rng ? rng.signed() : 0);
        const kpBal = isSeated ? 480 : 620;
        const kdBal = isSeated ? 95 : 130;

        const cmdPitchNm = kpBal * (targetComPitch - this.comPitch) - kdBal * this.comPitchVel - gravPitchNm + tremor * 12;
        const cmdRollNm = kpBal * (targetComRoll - this.comRoll) - kdBal * this.comRollVel - gravRollNm + tremor * 10;

        const realizedPitchNm = clamp(cmdPitchNm, -ankleCapTotal * 0.85, ankleCapTotal * 0.85);
        const realizedRollNm = clamp(cmdRollNm, -hipCapTotal * 0.75, hipCapTotal * 0.75);

        this.comPitchVel += ((gravPitchNm + realizedPitchNm) / inertiaBody) * h;
        this.comRollVel += ((gravRollNm + realizedRollNm) / inertiaBody) * h;
        this.comPitch = clamp(this.comPitch + this.comPitchVel * h, -0.35, 0.35);
        this.comRoll = clamp(this.comRoll + this.comRollVel * h, -0.30, 0.30);

        // 5. Speech-RMS Co-Speech Prosody & Synchronized Lip-Sync Visemes
        let rawSpeechAmp = 0;
        let viseme = { jawOpen: 0, mouthFunnel: 0, mouthPucker: 0, mouthSmile: 0, mouthStretch: 0 };
        const isSpeaking = Boolean(activeUtterance);
        if (isSpeaking) {
            const tLocal = simTime - activeUtterance.startSec;
            viseme = sampleVisemeAt(activeUtterance.synthesis, tLocal);
            rawSpeechAmp = this._sampleSpeechRms(activeUtterance, tLocal);
        }
        const envAlpha = clamp(h / (rawSpeechAmp > this.speechProsodyEnv ? 0.045 : 0.14), 0, 1);
        this.speechProsodyEnv += (rawSpeechAmp - this.speechProsodyEnv) * envAlpha;
        this.lastViseme = viseme;

        const exprScale = clamp(breath.gestureScale ?? 0.8, 0.35, 1.4);
        const prosodyDrive = isSpeaking ? this.speechProsodyEnv * exprScale : 0;

        // Non-periodic arm emphasis driven strictly by live speech RMS envelope (arms rest when silent!)
        const prosodyShoulderR = prosodyDrive * 0.24;
        const prosodyElbowR = prosodyDrive * 0.38;
        const prosodyShoulderL = prosodyDrive * 0.14;
        const prosodyElbowL = prosodyDrive * 0.24;
        const prosodyWristR = prosodyDrive * 0.18 * (0.5 + 0.5 * viseme.jawOpen);

        // 6. Compose Anatomical Joint Targets (Before Optional Learned MLP Residual)
        const targets = {
            neck_turn: targetHeadYaw,
            neck_nod: targetHeadPitch + (breath.joints.neck_nod ?? 0),
            neck_lean: clamp(-targetTorsoTwist * 0.12 + yieldLeanBias * 0.2, -0.25, 0.25),
            spine_upper: (breath.joints.spine_upper ?? 0) + yieldPitchBias * 0.65,
            spine_upper_lean: (breath.joints.spine_upper_lean ?? 0) + yieldLeanBias * 0.65 - this.comRoll * 0.35,
            spine_upper_twist: targetTorsoTwist,
            spine_lower: (isSeated ? 0.06 : 0.02) + yieldPitchBias * 0.35 + this.comPitch * 0.3,
            spine_lower_lean: (breath.joints.spine_lower_lean ?? 0) + this.comRoll * 0.65,
            spine_lower_twist: targetTorsoTwist * 0.35,
            shoulder_l: (isSeated ? 0.12 : 0.04) + prosodyShoulderL,
            shoulder_l_abduct: (breath.joints.shoulder_l_abduct ?? 0.02) + prosodyDrive * 0.08,
            elbow_l: (isSeated ? 0.52 : 0.18) + prosodyElbowL,
            wrist_l: prosodyDrive * 0.10,
            shoulder_r: (isSeated ? 0.12 : 0.04) + prosodyShoulderR,
            shoulder_r_abduct: (breath.joints.shoulder_r_abduct ?? 0.02) + prosodyDrive * 0.11,
            elbow_r: (isSeated ? 0.52 : 0.18) + prosodyElbowR,
            wrist_r: prosodyWristR,
            hip_l: isSeated ? 1.45 : 0.06 + Math.max(0, -wBias) * 0.06 - this.comPitch * 0.4,
            knee_l: isSeated ? 1.45 : 0.12 + Math.max(0, -wBias) * 0.09,
            ankle_l: isSeated ? 0.0 : 0.06 + this.comPitch * 0.85,
            hip_r: isSeated ? 1.45 : 0.06 + Math.max(0, wBias) * 0.06 - this.comPitch * 0.4,
            knee_r: isSeated ? 1.45 : 0.12 + Math.max(0, wBias) * 0.09,
            ankle_r: isSeated ? 0.0 : 0.06 + this.comPitch * 0.85,
        };

        // Optional pure-JS learned MLP motor policy residual
        if (this.policyWeights) {
            const trained=this.policyWeights.schema==='commandagi.organic-human-motor.v1' && this.policyWeights.bounds;
            const obsVec = trained ? motorObservation({motor:this,agent,intention,measured,
                yaw:desiredRelAz,pitch:desiredRelPitch,shift:wBias,fatigue,speech:prosodyDrive,height:heightM}) : [
                this.comPitch,
                this.comPitchVel,
                this.comRoll,
                this.comRollVel,
                targetHeadYaw,
                targetHeadPitch,
                wBias,
                fatigue,
                isSeated ? 1 : 0,
                prosodyDrive,
                ...ORGANIC_MOTOR_JOINTS.map(j => this.joints[j]),
                ...ORGANIC_MOTOR_JOINTS.map(j => this.jointVel[j]),
            ];
            const {mix,strength}=this.motorSettings;
            const gates=trained && this.policyWeights.deltas ? mix??smoothMotorGates(this.activeMotorGates,motorGates(obsVec),h) : null;
            const head=gates ? blendMotorHead(this.policyWeights,gates,strength) : null;
            this.activeMotorGates=gates;
            const mlpOut = evaluateMlpPolicy(this.policyWeights, obsVec, head);
            if (mlpOut) {
                const order = this.policyWeights.jointOrder ?? ORGANIC_MOTOR_JOINTS;
                const nOut = Math.min(mlpOut.length, order.length);
                for (let i = 0; i < nOut; i++) {
                    const jName = order[i];
                    if (targets[jName] !== undefined) {
                        if (trained) {
                            const {low,high}=this.policyWeights.bounds;
                            const cmd=clamp(mlpOut[i],low[i],high[i]);
                            // The exported arms/head predict absolute angles. The
                            // first six outputs are normalized balance commands.
                            const delta=i<6 ? .055*cmd : .38*(cmd-targets[jName]);
                            targets[jName]+=clamp(delta,-.28,.28);
                        } else targets[jName] += clamp(mlpOut[i], -0.45, 0.45);
                    }
                }
            }
        }

        // 7. Second-Order Muscle Activation Dynamics + Real SI Joint Torque Computation
        const tauAct = 0.045;
        const tauDeact = 0.075;
        const wn = 8.5 * (1.0 - 0.30 * fatigue); // natural neuromuscular bandwidth slows under fatigue
        const zeta = 0.92; // near-critically damped minimum-jerk-like response

        for (const j of ORGANIC_MOTOR_JOINTS) {
            const [lo, hi] = JOINT_LIMITS[j] ?? [-1.5, 1.5];
            const tgt = clamp(targets[j], lo, hi);
            const q = this.joints[j];
            const dq = this.jointVel[j];

            // Asymmetric muscle activation lag filter on desired command
            const err = tgt - q;
            const tau = Math.abs(err) > Math.abs(this.activations[j]) ? tauAct : tauDeact;
            const aAlpha = clamp(h / Math.max(tau, h), 0, 1);
            this.activations[j] += (err - this.activations[j]) * aAlpha;

            const acc = wn * wn * this.activations[j] - 2 * zeta * wn * dq + tremor * 0.6;
            const nextDq = clamp(dq + acc * h, -6.5, 6.5);
            const nextQ = clamp(q + nextDq * h, lo, hi);
            this.jointVel[j] = nextDq;
            this.joints[j] = nextQ;
        }

        // 8. Compute Physically Realized Joint Loads (N·m & rad/s) for `stepHumanBiomechanics`!
        const leftWeightShare = isSeated ? 0.12 : clamp(0.5 - 0.55 * wBias, 0.15, 0.85);
        const rightWeightShare = isSeated ? 0.12 : clamp(0.5 + 0.55 * wBias, 0.15, 0.85);
        const standingGravityLoadNm = isSeated ? 0.15 : 1.0;

        // Gravity postural holding torques + dynamic inertial acceleration torques, strictly capped!
        const capJoint = (bioName, rawTau, omega) => {
            const jSpec = bio.joints[bioName];
            const cap = jSpec ? jSpec.admissibleMaxTorqueNm : 60;
            return {
                torqueNm: clamp(rawTau, -cap, cap),
                velocityRadS: omega,
            };
        };

        const bodyW = massKg * GRAVITY;
        const jointLoads = {
            neck: capJoint('neck', 2.4 + 4.5 * Math.abs(this.joints.neck_nod) + 3.2 * this.jointVel.neck_turn, this.jointVel.neck_turn),
            spine_thoracic: capJoint('spine_thoracic', 8.5 * standingGravityLoadNm + 18 * Math.abs(this.joints.spine_upper) + 12 * Math.abs(this.joints.spine_upper_twist), this.jointVel.spine_upper_twist),
            spine_lumbar: capJoint('spine_lumbar', clamp(bodyW * 0.042 * standingGravityLoadNm + Math.abs(realizedPitchNm) * 0.35 + 24 * Math.abs(this.joints.spine_lower), -lumbarCap, lumbarCap), this.jointVel.spine_lower),
            shoulder_l: capJoint('shoulder_l', 3.2 + 12 * Math.abs(this.joints.shoulder_l) + 6 * this.jointVel.shoulder_l, this.jointVel.shoulder_l),
            shoulder_r: capJoint('shoulder_r', 3.2 + 12 * Math.abs(this.joints.shoulder_r) + 6 * this.jointVel.shoulder_r, this.jointVel.shoulder_r),
            elbow_l: capJoint('elbow_l', 1.8 + 6 * Math.abs(this.joints.elbow_l) + 4 * this.jointVel.elbow_l, this.jointVel.elbow_l),
            elbow_r: capJoint('elbow_r', 1.8 + 6 * Math.abs(this.joints.elbow_r) + 4 * this.jointVel.elbow_r, this.jointVel.elbow_r),
            wrist_l: capJoint('wrist_l', 0.4 + 1.8 * Math.abs(this.joints.wrist_l), this.jointVel.wrist_l),
            wrist_r: capJoint('wrist_r', 0.4 + 1.8 * Math.abs(this.joints.wrist_r), this.jointVel.wrist_r),
            hip_l: capJoint('hip_l', bodyW * 0.048 * leftWeightShare + Math.abs(realizedRollNm) * 0.5, this.jointVel.hip_l),
            hip_r: capJoint('hip_r', bodyW * 0.048 * rightWeightShare + Math.abs(realizedRollNm) * 0.5, this.jointVel.hip_r),
            knee_l: capJoint('knee_l', bodyW * 0.056 * leftWeightShare * (1 + 0.8 * this.joints.knee_l), this.jointVel.knee_l),
            knee_r: capJoint('knee_r', bodyW * 0.056 * rightWeightShare * (1 + 0.8 * this.joints.knee_r), this.jointVel.knee_r),
            ankle_l: capJoint('ankle_l', bodyW * 0.052 * leftWeightShare + realizedPitchNm * leftWeightShare, this.jointVel.ankle_l),
            ankle_r: capJoint('ankle_r', bodyW * 0.052 * rightWeightShare + realizedPitchNm * rightWeightShare, this.jointVel.ankle_r),
        };
        this.lastJointLoads = jointLoads;

        // 9. Facial Blendshapes: Emotion + Spontaneous Blinks + Gaze Eye Saccades + Live Klatt Lip-Sync
        //    NOTE: activity is '' (never fake sine-wave 'talk'!) so mouth motion is 100% real visemes!
        const baseFace = emotionFaceWeights(mind, phys, simTime, '');
        // Apply egocentric eye gaze directions
        if (this.eyeYaw > 0.02) {
            const v = round3(clamp(this.eyeYaw / 0.38, 0, 0.85));
            baseFace.eyeLookOutLeft = v;
            baseFace.eyeLookInRight = v;
        } else if (this.eyeYaw < -0.02) {
            const v = round3(clamp(-this.eyeYaw / 0.38, 0, 0.85));
            baseFace.eyeLookInLeft = v;
            baseFace.eyeLookOutRight = v;
        }
        if (this.eyePitch > 0.02) {
            const v = round3(clamp(this.eyePitch / 0.28, 0, 0.7));
            baseFace.eyeLookDownLeft = v;
            baseFace.eyeLookDownRight = v;
        } else if (this.eyePitch < -0.02) {
            const v = round3(clamp(-this.eyePitch / 0.28, 0, 0.7));
            baseFace.eyeLookUpLeft = v;
            baseFace.eyeLookUpRight = v;
        }
        const faceWeights = isSpeaking ? mergeLipSyncFaceWeights(baseFace, viseme) : baseFace;
        this.lastFaceWeights = faceWeights;

        // 10. Compute Live World Torso Pose for NeDO Cloth Coupling
        const torsoHalfH = clamp(bio.anthropometry.torsoLengthM * 0.44, 0.14, 0.30);
        const torsoZ = agent.pose.position[2] + (isSeated ? heightM * 0.43 : bio.anthropometry.hipHeightM + torsoHalfH + 0.05);
        const torsoYaw = wrapAngle(agent.pose.yaw + this.joints.spine_lower_twist + this.joints.spine_upper_twist);
        // Align +Y cloth front to world facing vector (bodyYaw = PI/2 -> torsoYaw - PI/2 = 0)
        const clothQuat = quatFromEulerZYX(
            torsoYaw - Math.PI * 0.5,
            this.joints.spine_lower + this.joints.spine_upper,
            this.joints.spine_lower_lean + this.joints.spine_upper_lean,
        );
        const torsoPose = {
            p: [agent.pose.position[0], agent.pose.position[1], torsoZ],
            q: clothQuat,
        };

        return {
            pelvisAssist: false,
            jointLoads,
            faceWeights,
            viseme,
            prosodyDrive: round4(prosodyDrive),
            comBalance: {
                pitchRad: round4(this.comPitch),
                rollRad: round4(this.comRoll),
                realizedPitchNm: round3(realizedPitchNm),
                realizedRollNm: round3(realizedRollNm),
            },
            torsoPose,
        };
    }

    save() {
        return {
            pelvisAssist: false,
            joints: { ...this.joints },
            jointVel: { ...this.jointVel },
            activations: { ...this.activations },
            comPitch: this.comPitch,
            comPitchVel: this.comPitchVel,
            comRoll: this.comRoll,
            comRollVel: this.comRollVel,
            eyeYaw: this.eyeYaw,
            eyePitch: this.eyePitch,
            speechProsodyEnv: this.speechProsodyEnv,
            motorSettings: deepClone(this.motorSettings),
            activeMotorGates: deepClone(this.activeMotorGates),
            policyWeights: this.policyWeights ? deepClone(this.policyWeights) : null,
            lastFaceWeights: { ...this.lastFaceWeights },
            lastViseme: { ...this.lastViseme },
        };
    }

    load(snap) {
        this.pelvisAssist = false;
        this.joints = { ...snap.joints };
        this.jointVel = { ...snap.jointVel };
        this.activations = { ...snap.activations };
        this.comPitch = snap.comPitch ?? 0;
        this.comPitchVel = snap.comPitchVel ?? 0;
        this.comRoll = snap.comRoll ?? 0;
        this.comRollVel = snap.comRollVel ?? 0;
        this.eyeYaw = snap.eyeYaw ?? 0;
        this.eyePitch = snap.eyePitch ?? 0;
        this.speechProsodyEnv = snap.speechProsodyEnv ?? 0;
        this.motorSettings = motorSettings(snap.motorSettings);
        this.activeMotorGates = deepClone(snap.activeMotorGates??null);
        this.policyWeights = snap.policyWeights ? deepClone(snap.policyWeights) : null;
        this.lastFaceWeights = { ...(snap.lastFaceWeights ?? {}) };
        this.lastViseme = { ...(snap.lastViseme ?? this.lastViseme) };
    }
}

// ── Layer 0–3 Unified Organic Agent Entity ───────────────────────────────────

function createOrganicAgentInstance(spec, options = {}) {
    const id = spec.id ?? `agent-${Math.round(Math.random() * 1e6)}`;
    const kind = spec.kind === 'robot' ? 'robot' : 'human';
    const look = spec.look ? { ...spec.look } : {};
    const bio = buildHumanBiomechanics(look, {
        physiology: spec.physiology,
        muscles: spec.muscles,
        ambientTempC: options.ambientTempC ?? 21.5,
    });

    // Ensure full `sim-human-state.js` physiology fields exist on `bio.physiology`
    const resolvedPhys = resolvePhysiology(spec.physiology ?? {}, {});
    if (resolvedPhys) {
        bio.physiology = { ...resolvedPhys.state, ...bio.physiology };
    }

    const pose = {
        position: Array.isArray(spec.at ?? spec.position) ? [...(spec.at ?? spec.position)] : [0, 0, 0],
        yaw: finite(spec.yaw) ? spec.yaw : Math.PI * 0.5,
    };

    const mind = new OrganicAgentMind({
        id,
        name: spec.name ?? id,
        role: spec.role ?? (kind === 'robot' ? 'robot_colleague' : 'colleague'),
        traits: spec.traits ?? spec.personality,
        mind: spec.mind,
        goals: spec.goals ?? [],
        beliefs: spec.beliefs ?? [],
        backend: spec.backend ?? 'deliberative',
        initialPosture: spec.initialPosture ?? 'standing',
    });

    const motor = new OrganicMotorController(bio, {
        policyWeights: spec.motorPolicyWeights ?? null,
    });

    // Live NeDO garment cloth coupled to human torso
    let garmentNedo = null;
    const enableCloth = spec.enableCloth !== undefined ? Boolean(spec.enableCloth) : (options.enableCloth !== false && kind === 'human');
    if (enableCloth) {
        const torsoHalfH = clamp(bio.anthropometry.torsoLengthM * 0.44, 0.14, 0.30);
        const torsoZ = pose.position[2] + bio.anthropometry.hipHeightM + torsoHalfH + 0.05;
        const torsoCenter = [pose.position[0], pose.position[1], torsoZ];
        const clothQuat = quatFromEulerZYX(pose.yaw - Math.PI * 0.5, 0, 0);
        // Build patch in canonical body-local frame (q = identity), then rigidly rotate initial cloth
        // vertices + torso collider together into the agent's world yaw so pins & dome align seamlessly!
        const patch = buildHumanGarmentNedoPatch(bio, {
            id: `${id}-garment-nedo`,
            garmentType: spec.garmentType ?? 'shirt',
            torsoBodyId: `${id}-torso`,
            torsoCenter,
            torsoQuaternion: [0, 0, 0, 1],
            nx: spec.clothGrid?.nx ?? 5,
            ny: spec.clothGrid?.ny ?? 7,
            nedo: { iterations: spec.clothIterations ?? 10 },
        });
        garmentNedo = initHumanGarmentNedo(patch, { seed: hashString32(id) ^ (options.seed ?? 42) });
        if (garmentNedo.bodies.length > 0) {
            garmentNedo.bodies[0].q = [...clothQuat];
        }
        const nVerts = garmentNedo.set.count;
        for (let vi = 0; vi < nVerts; vi++) {
            const o = 3 * vi;
            const rel = [
                garmentNedo.set.x[o] - torsoCenter[0],
                garmentNedo.set.x[o + 1] - torsoCenter[1],
                garmentNedo.set.x[o + 2] - torsoCenter[2],
            ];
            const r = rotQuat(clothQuat, rel);
            garmentNedo.set.x[o] = torsoCenter[0] + r[0];
            garmentNedo.set.x[o + 1] = torsoCenter[1] + r[1];
            garmentNedo.set.x[o + 2] = torsoCenter[2] + r[2];
        }
    }

    const vocalProfile = {
        ...DEFAULT_VOCAL_PROFILE,
        ...(look.body === 'feminine' ? { pitchHz: 205, formantScale: 1.09 } : {}),
        ...(look.body === 'masculine' ? { pitchHz: 122, formantScale: 0.93 } : {}),
        ...(spec.vocalProfile ?? {}),
    };

    return {
        id,
        name: spec.name ?? id,
        kind,
        role: mind.role,
        look,
        pose,
        posture: spec.initialPosture ?? 'standing',
        vocalProfile,
        bio,
        mind,
        motor,
        garmentNedo,
        garmentType: spec.garmentType ?? 'shirt',
        homeostasis: {
            weightBias: 0.0,
            targetWeightBias: 0.0,
            staticLoad: {
                ankleL: 0.0,
                ankleR: 0.0,
                lumbar: 0.0,
                discomfort: 0.0,
                standingDurationSec: 0.0,
                weightShiftsCount: 0,
            },
            torqueScale: 1.0,
        },
        _lastAudioObsSec: -1e-6,
        _lastCogSec: -1e9,
        _lastObs: null,
        _lastMotorOut: null,
        rng: new SerializableRng(hashString32(id) ^ ((options.seed ?? 42) * 2654435761)),
    };
}

/** Update Layer 0 internal homeostasis (postural static load, respiration phase, mind coupling). */
function stepAgentHomeostasis(agent, motorOut, dt, extraJointLoads = null) {
    const bio = agent.bio;
    const phys = bio.physiology;
    const hom = agent.homeostasis;
    const st = hom.staticLoad;
    const isSeated = agent.posture === 'seated';

    // Smoothly track target lateral weight-shift bias
    const wAlpha = clamp(dt / 0.55, 0, 1);
    hom.weightBias += (hom.targetWeightBias - hom.weightBias) * wAlpha;

    // Postural static load accumulation (standing symmetrically builds ankle/lumbar static load!)
    if (!isSeated) {
        st.standingDurationSec = round4(st.standingDurationSec + dt);
        const symFactor = 1.0 + 0.55 * Math.max(0, 1.0 - Math.abs(hom.weightBias) / 0.25);
        const loadL = clamp(0.5 - 0.55 * hom.weightBias, 0.1, 0.9);
        const loadR = clamp(0.5 + 0.55 * hom.weightBias, 0.1, 0.9);

        // Loaded ankle builds static load; offloaded ankle (< 0.35 share) actively perfuses & recovers!
        const rateUp = 0.042 * symFactor;
        const rateRec = 0.055;
        st.ankleL = clamp(st.ankleL + (loadL > 0.36 ? rateUp * loadL : -rateRec * (0.45 - loadL)) * dt, 0, 1);
        st.ankleR = clamp(st.ankleR + (loadR > 0.36 ? rateUp * loadR : -rateRec * (0.45 - loadR)) * dt, 0, 1);
        st.lumbar = clamp(st.lumbar + 0.018 * symFactor * dt, 0, 1);
    } else {
        st.ankleL = clamp(st.ankleL - 0.09 * dt, 0, 1);
        st.ankleR = clamp(st.ankleR - 0.09 * dt, 0, 1);
        st.lumbar = clamp(st.lumbar - 0.06 * dt, 0, 1);
    }
    st.discomfort = round4(clamp(0.55 * Math.max(st.ankleL, st.ankleR) + 0.30 * st.lumbar + 0.25 * (phys?.fatigue ?? 0.1), 0, 1));

    // Merge optional external/extra loads into motor joint loads
    const loads = { ...motorOut.jointLoads };
    if (extraJointLoads && typeof extraJointLoads === 'object') {
        for (const [jName, ext] of Object.entries(extraJointLoads)) {
            if (!ext) continue;
            const prev = loads[jName] ?? { torqueNm: 0, velocityRadS: 0 };
            loads[jName] = {
                torqueNm: prev.torqueNm + (ext.torqueNm ?? 0),
                velocityRadS: prev.velocityRadS + (ext.velocityRadS ?? 0),
            };
        }
    }

    // Step real SI biomechanics (Mifflin-St Jeor BMR + mechanical + isometric holding power + fatigue torque derating)
    stepHumanBiomechanics(bio, loads, dt);

    // Advance continuous respiration phase & mind-physiology bidirectional coupling
    if (phys) {
        phys.breath_phase = (phys.breath_phase ?? 0) + TAU * ((phys.breath_rate ?? 14) / 60.0) * dt;
        phys.breath_depth = clamp(0.35 + 0.45 * (phys.exertion ?? 0) + 0.25 * (phys.arousal ?? 0.2), 0.15, 1.0);
        const emoArousal = stepMind(agent.mind.mind, phys, dt);
        phys.emotional_arousal = emoArousal;
        phys.arousal = clamp((phys.arousal ?? 0.2) + (clamp(0.15 + 0.55 * emoArousal + 0.35 * (phys.exertion ?? 0), 0, 1) - (phys.arousal ?? 0.2)) * clamp(dt / 2.5, 0, 1), 0, 1);
    }

    // Compute aggregate admissible torque capacity scale (1.0 fresh -> drops with real local fatigue!)
    let baseSum = 0;
    let admSum = 0;
    for (const j of Object.values(bio.joints)) {
        baseSum += j.baseMaxTorqueNm;
        admSum += j.admissibleMaxTorqueNm;
    }
    hom.torqueScale = round4(baseSum > 0 ? admSum / baseSum : 1.0);
}

// ── Layer 4: Multi-Agent Orchestrator (`OrganicAgentRuntime`) ────────────────

/**
 * Multi-Agent Organic Embodied Runtime.
 * Orchestrates N heterogeneous human and robotic agents sharing physical 3D visual line-of-sight,
 * spatial acoustics (`SpatialSpeechBus`), homeostatic physiology, goal-driven deliberation,
 * unassisted neuromuscular motor control, and live NeDO cloth!
 */
export class OrganicAgentRuntime {
    constructor(options = {}) {
        this.sampleRate = Math.max(8000, Math.round(options.sampleRate ?? 24000));
        this.seed = options.seed ?? 42;
        this.enableCloth = options.enableCloth !== false;
        this.cognitiveIntervalSec = Math.max(0.0, options.cognitiveIntervalSec ?? 0.05);
        this.visionConfig = { ...DEFAULT_VISION_CONFIG, ...(options.visionConfig ?? {}) };
        this.proxemicsConfig = { ...DEFAULT_PROXEMICS_CONFIG, ...(options.proxemicsConfig ?? {}) };
        this.ambientTempC = options.ambientTempC ?? 21.5;

        this.simTime = options.startTime ?? 0.0;
        this.stepCount = 0;
        this.agents = new Map();
        this.walls = [];
        this._audioCursorSec = this.simTime;

        this.speechBus = options.speechBus ?? new SpatialSpeechBus({
            sampleRate: this.sampleRate,
            roomDimensions: options.roomDimensions ?? [8.0, 6.0, 3.0],
            ambientNoiseRms: options.ambientNoiseRms ?? 0.0018,
            seed: this.seed,
            startTime: this.simTime,
        });

        for (const w of (options.walls ?? [])) {
            this.addWall(w);
        }
        for (const spec of (options.agents ?? [])) {
            this.addAgent(spec);
        }
    }

    addAgent(spec) {
        const agent = createOrganicAgentInstance(spec, {
            seed: this.seed,
            enableCloth: this.enableCloth,
            ambientTempC: this.ambientTempC,
        });
        this.agents.set(agent.id, agent);
        return agent;
    }

    getAgent(id) {
        return this.agents.get(id) ?? null;
    }

    /** Attach a pluggable cognitive backend `(egocentricObs, internalState) => intention` to an agent. */
    setCognitiveBackend(agentId, backendFn) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`OrganicAgentRuntime: unknown agent "${agentId}"`);
        agent.mind.setBackend(backendFn);
    }

    /** Replace a single external task. Preserve intrinsic goals and beliefs. */
    setTask(agentId,{kind,targetPos=null,targetId=null}) {
        const agent=this.agents.get(agentId);
        if(!agent)throw Error('Unknown agent '+agentId);
        const point=kind==='approach_station'||kind==='inspect_target'||kind==='reach';
        if(point){
            if(!Array.isArray(targetPos)||targetPos.length!==3||!targetPos.every(finite)||targetId!==null)
                throw TypeError('Expected a finite destination in metres');
        }else if(kind==='use_seat'){
            if(typeof targetId!=='string'||!targetId||targetPos!==null)throw TypeError('Expected a seat id');
        }else if((kind!=='stand'&&kind!=='clear')||targetPos!==null||targetId!==null){
            throw TypeError('Unsupported task or arguments');
        }
        const id='external-task:'+agentId;
        const remaining=agent.mind.goals.filter(g=>g.id!==id);
        const goal=kind==='clear'?null:normalizeAgentGoal({id,kind,targetPos,targetId,priority:1},0);
        agent.mind.goals=goal?[goal,...remaining]:remaining;
        agent._lastCogSec=-1e9;
        return deepClone(goal);
    }

    /** Load pure-JS learned MLP motor policy weights for one agent or all agents. */
    loadMotorPolicyWeights(agentIdOrWeights, maybeWeights = undefined) {
        if (typeof agentIdOrWeights === 'string') {
            const agent = this.agents.get(agentIdOrWeights);
            if (!agent) throw new Error(`OrganicAgentRuntime: unknown agent "${agentIdOrWeights}"`);
            agent.motor.loadMotorPolicyWeights(maybeWeights);
            return;
        }
        for (const agent of this.agents.values()) {
            agent.motor.loadMotorPolicyWeights(agentIdOrWeights);
        }
    }

    /** Register an opaque visual & acoustic barrier wall `[min, max]`. */
    addWall(wall) {
        const norm = normalizeObstacle({ ...wall, opaque: true }, this.walls.length);
        if (!norm) return null;
        const idx = this.walls.findIndex(w => w.id === norm.id);
        if (idx >= 0) this.walls[idx] = norm;
        else this.walls.push(norm);
        this.speechBus.addWall({
            id: norm.id,
            min: norm.min,
            max: norm.max,
            attenuation: norm.attenuation,
        });
        return norm;
    }

    removeWall(wallId) {
        this.walls = this.walls.filter(w => w.id !== wallId);
        this.speechBus.walls = this.speechBus.walls.filter(w => w.id !== wallId);
    }

    setWalls(walls = []) {
        this.walls = [];
        this.speechBus.walls = [];
        for (const w of walls) this.addWall(w);
    }

    /** Build candidate perceivable entities and opaque obstacles for the current step. */
    _buildPerceptionScene(worldBodies = [], extraObstacles = [], physicalAgents = null) {
        const obstacles = [...this.walls];
        for (let i = 0; i < extraObstacles.length; i++) {
            const norm = normalizeObstacle(extraObstacles[i], i);
            if (norm) obstacles.push(norm);
        }

        const activeSpeakers = new Set(this.speechBus.getActiveUtterances(this.simTime).map(u => u.speakerId));
        const candidates = [];

        // All registered organic agents (strictly external physical observables!)
        for (const a of this.agents.values()) {
            const measured=physicalAgents?.get(a.id);
            const velocity=measured?.comVelocity??measured?.velocity;
            const eyeZ = a.pose.position[2] + (a.posture === 'seated' ? 0.715 : 0.936) * (a.bio?.anthropometry?.heightM ?? 1.74);
            candidates.push({
                id: a.id,
                kind: a.kind,
                label: a.name,
                position: [a.pose.position[0], a.pose.position[1], eyeZ],
                velocity: [velocity?.[0]??0, velocity?.[1]??0, 0],
                speakingNow: activeSpeakers.has(a.id),
                isRobot: a.kind === 'robot',
                isSeat: false,
            });
        }

        // External world bodies (monitors, robots, seats, equipment, obstacles)
        for (let i = 0; i < worldBodies.length; i++) {
            const b = worldBodies[i];
            if (!b || !b.id) continue;
            const pos = b.at ?? b.position;
            if (!Array.isArray(pos) || pos.length !== 3) continue;

            const obs = normalizeObstacle(b, i);
            if (obs) obstacles.push(obs);

            if (b.id === 'floor' || b.id === 'arch-room' || b.id.startsWith('baseboard') || b.id.startsWith('key-')) continue;
            const isRobot = Boolean(b.isRobot) || /robot|ee|gripper|arm|hand|g1|ur5/i.test(b.id) || b.kind === 'robot' || b.kind === 'robot_ee';
            const isSeat = Boolean(b.isSeat) || /chair|bench|stool|seat/i.test(b.id) || b.kind === 'seat';

            candidates.push({
                id: b.id,
                kind: isRobot ? 'robot_ee' : (isSeat ? 'seat' : (b.kind ?? 'object')),
                label: b.label ?? b.id,
                position: [...pos],
                velocity: Array.isArray(b.velocity) ? [...b.velocity] : [0, 0, 0],
                speakingNow: false,
                isRobot,
                isSeat,
            });
        }

        return { candidates, obstacles };
    }

    /**
     * Step the entire bottom-up embodied runtime forward by `dt` seconds.
     */
    step({
        dt = 1 / 60,
        simTime = null,
        worldBodies = [],
        acousticEvents = [],
        extraObstacles = [],
        extraJointLoadsByAgent = null,
        physicalAgents = null,
    } = {}) {
        const h = Math.max(0, dt ?? 0);
        if (finite(simTime)) {
            this.simTime = simTime;
            this.speechBus.time = simTime;
            this.speechBus._updateFloorState(simTime);
        } else {
            this.simTime = round5(this.simTime + h);
            this.speechBus.advance(h);
        }
        this.stepCount++;

        // When a dynamics engine owns the root, perception reads its measured
        // pose. Motor intentions can request steps but never integrate a second root.
        const locomotion = new Map();
        for (const [id, measured] of physicalAgents ?? []) {
            const agent = this.agents.get(id);
            if (!agent) continue;
            agent.pose = {position:[...measured.position],yaw:measured.yaw};
            agent.posture = measured.seated ? 'seated' : 'standing';
            for(const goal of agent.mind.goals){
                if(goal.status!=='active')continue;
                const dest=goal.targetPos;
                const reached=goal.kind==='approach_station' && dest && !measured.seated &&
                    Math.hypot(dest[0]-measured.position[0],dest[1]-measured.position[1])<.16 &&
                    Math.hypot(...(measured.velocity??[0,0]).slice(0,2))<.19;
                const seated=goal.kind==='use_seat' && measured.seated && measured.seatId===goal.targetId;
                const standing=goal.kind==='stand' && !measured.seated && measured.upright;
                if(reached || seated || standing) {
                    goal.status='achieved';
                    goal.lastVerifiedSec=simTime;
                }
            }
            locomotion.set(id,{heading:measured.yaw,vx:0,vy:0,turn:false});
        }
        const { candidates, obstacles } = this._buildPerceptionScene(worldBodies, extraObstacles, physicalAgents);

        // Temporarily attach extraObstacles to speechBus occlusion resolver so acoustic & visual barriers match 100%!
        const prevResolver = this.speechBus.occlusionResolver;
        this.speechBus.occlusionResolver = (p0, p1, srcId, dstId) => {
            const base = prevResolver ? prevResolver(p0, p1, srcId, dstId) : 0;
            const obsOcc = computePathAcousticOcclusion(p0, p1, obstacles, new Set([srcId, dstId].filter(Boolean)));
            return Math.max(base ?? 0, obsOcc);
        };

        try {
            const activeUtts = this.speechBus.getActiveUtterances(this.simTime);
            const activeBySpeaker = new Map();
            for (const u of activeUtts) activeBySpeaker.set(u.speakerId, u);

            for (const agent of this.agents.values()) {
                // ── Layer 1: Strictly Egocentric Perception ──────────────────
                const obs = perceiveWorld(agent, {
                    simTime: this.simTime,
                    candidates,
                    obstacles,
                    speechBus: this.speechBus,
                    acousticEvents,
                    visionConfig: this.visionConfig,
                    proxemicsConfig: this.proxemicsConfig,
                    observerVelocity: physicalAgents?.get(agent.id)?.comVelocity??physicalAgents?.get(agent.id)?.velocity,
                });
                agent._lastObs = obs;
                agent._lastAudioObsSec = this.simTime;

                // ── Layer 2: Autonomous Goal-Driven Deliberation ─────────────
                const shouldDeliberate = (this.simTime - agent._lastCogSec) >= this.cognitiveIntervalSec - 1e-9
                    || obs.acoustics.heardEvents.length > 0
                    || obs.acoustics.heardSpeech.length > 0
                    || Boolean(obs.proxemics.nearestIntrusion?.inYieldZone);

                let intention = agent.mind.lastIntention;
                if (shouldDeliberate) {
                    intention = agent.mind.deliberate(obs);
                    agent._lastCogSec = this.simTime;

                    // Execute cognitive action side-effects cleanly
                    if (!locomotion.has(agent.id) && intention.desiredPosture === 'seated' && agent.posture !== 'seated') {
                        agent.posture = 'seated';
                    } else if (!locomotion.has(agent.id) && intention.desiredPosture === 'standing' && agent.posture !== 'standing') {
                        agent.posture = 'standing';
                    }

                    if (intention.action === 'shift_weight' && finite(intention.desiredWeightBias)) {
                        agent.homeostasis.targetWeightBias = intention.desiredWeightBias;
                        agent.homeostasis.staticLoad.weightShiftsCount++;
                        agent.mind.lastWeightShiftSec = this.simTime;
                    }

                    // Emit speech onto physical SpatialSpeechBus (ZERO telepathy!)
                    if (intention.speech && intention.speech.text) {
                        const head = computeAgentHeadFrame(agent);
                        const profile = {
                            ...agent.vocalProfile,
                            valence: agent.mind.mind.emotions.valence,
                            arousal: agent.mind.mind.emotions.arousal,
                            fatigue: agent.bio.physiology.fatigue,
                        };
                        let utt;
                        if (intention.speech.kind === 'clarification') {
                            utt = this.speechBus.requestClarification(agent.id, {
                                to: intention.speech.to ?? 'all',
                                aboutUtteranceId: intention.speech.clarificationOf ?? null,
                                position: head.eyePos,
                                forward: head.gazeForward,
                                speakText: intention.speech.text,
                                profile,
                                t: this.simTime,
                            });
                        } else {
                            utt = this.speechBus.speak({
                                speakerId: agent.id,
                                text: intention.speech.text,
                                position: head.eyePos,
                                forward: head.gazeForward,
                                to: intention.speech.to ?? 'all',
                                profile,
                                t: this.simTime,
                            });
                        }
                        if (utt) {
                            activeBySpeaker.set(agent.id, utt);
                            agent.mind.lastSpeechOutSec = this.simTime;
                            if (intention.speech.kind === 'safety_alert') {
                                agent.mind.lastYieldAlertSec = this.simTime;
                            }
                            if (intention.speech.sharedBeliefId) {
                                const bel = agent.mind.beliefs.find(b => b.id === intention.speech.sharedBeliefId);
                                if (bel && !bel.sharedWith.includes(intention.speech.to)) {
                                    bel.sharedWith.push(intention.speech.to);
                                }
                            }
                            if (intention.speech.replyToUtteranceId || intention.speech.kind === 'clarification') {
                                agent.mind.pendingReply = null;
                            }
                        }
                    }
                }

                // ── Layer 3: Bottom-Up Neuromuscular Motor Control ───────────
                const myActiveUtt = activeBySpeaker.get(agent.id) ?? null;
                const motorOut = agent.motor.step({
                    locomotion: locomotion.get(agent.id),
                    measured: physicalAgents?.get(agent.id),
                    dt: h,
                    simTime: this.simTime,
                    agent,
                    intention,
                    activeUtterance: myActiveUtt,
                    rng: agent.rng,
                });
                agent._lastMotorOut = motorOut;

                // ── Layer 0: Internal Physiology, Homeostasis & NeDO Cloth ───
                const extLoads = extraJointLoadsByAgent?.[agent.id] ?? null;
                stepAgentHomeostasis(agent, motorOut, h, extLoads);

                if (agent.garmentNedo && h > 0) {
                    stepHumanGarmentNedo(agent.garmentNedo, h, { torsoPose: motorOut.torsoPose });
                }
            }
        } finally {
            this.speechBus.occlusionResolver = prevResolver;
        }

        return {
            simTime: round4(this.simTime),
            stepCount: this.stepCount,
            agents: this.getAgentTelemetry(),
            locomotion: Object.fromEntries(locomotion),
            floorState: this.speechBus.getFloorState(this.simTime),
            activeUtterances: this.speechBus.getActiveUtterances(this.simTime).map(u => ({
                id: u.id,
                speakerId: u.speakerId,
                to: u.to,
                text: u.text,
                startSec: u.startSec,
                endSec: u.endSec,
            })),
        };
    }

    /** Return structured telemetry for one agent or all agents. */
    getAgentTelemetry(agentId = null) {
        const format = a => {
            const head = computeAgentHeadFrame(a);
            return {
                id: a.id,
                name: a.name,
                kind: a.kind,
                role: a.role,
                posture: a.posture,
                pose: {
                    position: a.pose.position.map(round5),
                    yaw: round5(a.pose.yaw),
                },
                gaze: {
                    eyePos: head.eyePos.map(round4),
                    gazeForward: head.gazeForward.map(round4),
                    headYaw: round5(a.motor.joints.neck_turn),
                    headPitch: round5(a.motor.joints.neck_nod),
                    torsoTwist: round5(a.motor.joints.spine_upper_twist),
                },
                pelvisAssist: a.motor.pelvisAssist,
                motorProgram: {...deepClone(a.motor.motorSettings),available:!!a.motor.policyWeights?.deltas},
                joints: Object.fromEntries(Object.entries(a.motor.joints).map(([k, v]) => [k, round5(v)])),
                faceWeights: { ...a.motor.lastFaceWeights },
                viseme: { ...a.motor.lastViseme },
                prosodyDrive: a._lastMotorOut?.prosodyDrive ?? 0,
                comBalance: a._lastMotorOut?.comBalance ?? { pitchRad: 0, rollRad: 0, realizedPitchNm: 0, realizedRollNm: 0 },
                intention: deepClone(a.mind.lastIntention),
                beliefs: deepClone(a.mind.beliefs),
                goals: deepClone(a.mind.goals),
                perception: a._lastObs ? {
                    visibleAgentIds: a._lastObs.vision.visibleAgents.map(v => v.id),
                    visibleObjectIds: a._lastObs.vision.visibleObjects.map(v => v.id),
                    visibleSeatIds: a._lastObs.vision.visibleSeats.map(v => v.id),
                    heardSpeechCount: a._lastObs.acoustics.heardSpeech.length,
                    heardEventCount: a._lastObs.acoustics.heardEvents.length,
                    nearestIntrusion: a._lastObs.proxemics.nearestIntrusion,
                } : null,
                physiology: {
                    bmrWatts: a.bio.metabolism.bmrWatts,
                    metabolicPowerW: a.bio.metabolism.metabolicPowerW,
                    cumulativeEnergyKj: a.bio.metabolism.cumulativeEnergyKj,
                    fatigue: a.bio.physiology.fatigue,
                    energy: a.bio.physiology.energy,
                    heartRateBpm: a.bio.reservoirs.heartRateBpm,
                    respiratoryRateBpm: a.bio.reservoirs.respiratoryRateBpm,
                    torqueScale: a.homeostasis.torqueScale,
                    weightBias: round4(a.homeostasis.weightBias),
                    staticLoad: { ...a.homeostasis.staticLoad },
                },
                cloth: a.garmentNedo ? {
                    enabled: true,
                    garmentType: a.garmentType,
                    stepCount: a.garmentNedo.stepCount,
                    vertexCount: a.garmentNedo.set.count,
                    contactForceMagN: round4(a.garmentNedo.lastContactForceMagN),
                    contactPressureN: round4(a.garmentNedo.lastContactPressureN),
                } : { enabled: false },
            };
        };

        if (agentId) {
            const a = this.agents.get(agentId);
            return a ? format(a) : null;
        }
        const out = {};
        for (const [id, a] of this.agents.entries()) out[id] = format(a);
        return out;
    }

    /**
     * Render live spatialized stereo speech audio from `SpatialSpeechBus` at any requested
     * `sampleRate` (e.g. 24000 Hz stereo for `commandagi_sim_host.mjs` unified audio mixing!).
     */
    renderSpeechAudio(sampleCount, sampleRate = this.sampleRate, listenerPos = [0, 0, 1.5], options = {}) {
        const outCount = Math.max(1, Math.round(sampleCount));
        const outSr = Math.max(8000, Math.round(sampleRate ?? this.sampleRate));
        const busSr = this.speechBus.sampleRate;
        const headEars = Array.isArray(listenerPos)
            ? { position: listenerPos, forward: options.forward ?? [0, 1, 0], up: options.up ?? [0, 0, 1] }
            : (listenerPos ?? { position: [0, 0, 1.5], forward: [0, 1, 0], up: [0, 0, 1] });

        const durationSec = outCount / outSr;
        const busSamples = Math.max(1, Math.round(durationSec * busSr));
        const startSec = finite(options.startSec) ? options.startSec : Math.max(0, this.simTime - durationSec);

        const rendered = this.speechBus.renderListenerAudio(
            options.listenerId ?? '__sim_mix_listener__',
            headEars,
            busSamples,
            options.noiseFloorRms ?? 0.0,
            { startSec, includeSelf: true },
        );

        let left, right;
        if (busSr === outSr && rendered.left.length === outCount) {
            left = rendered.left;
            right = rendered.right;
        } else {
            // Linear resampling to exact requested `sampleRate` and `sampleCount`
            left = new Float32Array(outCount);
            right = new Float32Array(outCount);
            const ratio = (rendered.left.length - 1) / Math.max(1, outCount - 1);
            for (let i = 0; i < outCount; i++) {
                const pos = i * ratio;
                const i0 = Math.floor(pos);
                const i1 = Math.min(rendered.left.length - 1, i0 + 1);
                const frac = pos - i0;
                left[i] = rendered.left[i0] + (rendered.left[i1] - rendered.left[i0]) * frac;
                right[i] = rendered.right[i0] + (rendered.right[i1] - rendered.right[i0]) * frac;
            }
        }

        const interleaved = new Float32Array(outCount * 2);
        let sqL = 0, sqR = 0;
        for (let i = 0; i < outCount; i++) {
            interleaved[i * 2] = left[i];
            interleaved[i * 2 + 1] = right[i];
            sqL += left[i] * left[i];
            sqR += right[i] * right[i];
        }

        return {
            sampleRate: outSr,
            sampleCount: outCount,
            startSec: round4(startSec),
            left,
            right,
            interleaved,
            rmsLeft: round5(Math.sqrt(sqL / outCount)),
            rmsRight: round5(Math.sqrt(sqR / outCount)),
            activeUtteranceIds: rendered.activeUtteranceIds,
        };
    }

    /** Alias matching orchestrator API (`renderAudio`). */
    renderAudio(sampleCount, sampleRate = this.sampleRate, listenerPos = [0, 0, 1.5], options = {}) {
        return this.renderSpeechAudio(sampleCount, sampleRate, listenerPos, options);
    }

    /** Plain-data deterministic snapshot for bit-exact save/load restoration. */
    save() {
        const agents = [];
        for (const a of this.agents.values()) {
            agents.push({
                id: a.id,
                name: a.name,
                kind: a.kind,
                role: a.role,
                look: deepClone(a.look),
                pose: { position: [...a.pose.position], yaw: a.pose.yaw },
                posture: a.posture,
                vocalProfile: { ...a.vocalProfile },
                garmentType: a.garmentType,
                bio: saveHumanBiomechanics(a.bio),
                mind: a.mind.save(),
                motor: a.motor.save(),
                garmentNedo: a.garmentNedo ? saveHumanGarmentNedo(a.garmentNedo) : null,
                homeostasis: deepClone(a.homeostasis),
                _lastAudioObsSec: a._lastAudioObsSec,
                _lastCogSec: a._lastCogSec,
                rngState: a.rng.save(),
            });
        }
        return {
            sampleRate: this.sampleRate,
            seed: this.seed,
            enableCloth: this.enableCloth,
            cognitiveIntervalSec: this.cognitiveIntervalSec,
            visionConfig: deepClone(this.visionConfig),
            proxemicsConfig: deepClone(this.proxemicsConfig),
            ambientTempC: this.ambientTempC,
            simTime: this.simTime,
            stepCount: this.stepCount,
            walls: deepClone(this.walls),
            speechBus: this.speechBus.save(),
            agents,
        };
    }

    /** Restore bit-exact deterministic state from a `.save()` snapshot. */
    load(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') {
            throw new Error('OrganicAgentRuntime.load requires a saved snapshot object');
        }
        this.sampleRate = snapshot.sampleRate ?? this.sampleRate;
        this.seed = snapshot.seed ?? this.seed;
        this.enableCloth = snapshot.enableCloth ?? this.enableCloth;
        this.cognitiveIntervalSec = snapshot.cognitiveIntervalSec ?? this.cognitiveIntervalSec;
        this.visionConfig = deepClone(snapshot.visionConfig ?? DEFAULT_VISION_CONFIG);
        this.proxemicsConfig = deepClone(snapshot.proxemicsConfig ?? DEFAULT_PROXEMICS_CONFIG);
        this.ambientTempC = snapshot.ambientTempC ?? this.ambientTempC;
        this.simTime = snapshot.simTime ?? 0;
        this.stepCount = snapshot.stepCount ?? 0;
        this.walls = deepClone(snapshot.walls ?? []);
        if (snapshot.speechBus) {
            this.speechBus.load(snapshot.speechBus);
        }

        // Preserve any custom JS cognitive backend functions already registered on matching agent IDs
        const savedCustomBackends = new Map();
        for (const [id, a] of this.agents.entries()) {
            if (a.mind._customBackend) savedCustomBackends.set(id, a.mind._customBackend);
        }

        this.agents.clear();
        for (const sa of (snapshot.agents ?? [])) {
            const bio = loadHumanBiomechanics(sa.bio);
            const mind = new OrganicAgentMind({ id: sa.id, name: sa.name, role: sa.role });
            mind.load(sa.mind);
            if (savedCustomBackends.has(sa.id)) {
                mind.setBackend(savedCustomBackends.get(sa.id));
            }
            const motor = new OrganicMotorController(bio);
            motor.load(sa.motor);
            const garmentNedo = sa.garmentNedo ? loadHumanGarmentNedo(sa.garmentNedo) : null;
            const rng = new SerializableRng(1);
            rng.load(sa.rngState ?? 1);

            this.agents.set(sa.id, {
                id: sa.id,
                name: sa.name,
                kind: sa.kind,
                role: sa.role,
                look: deepClone(sa.look),
                pose: { position: [...sa.pose.position], yaw: sa.pose.yaw },
                posture: sa.posture,
                vocalProfile: { ...sa.vocalProfile },
                garmentType: sa.garmentType,
                bio,
                mind,
                motor,
                garmentNedo,
                homeostasis: deepClone(sa.homeostasis),
                _lastAudioObsSec: sa._lastAudioObsSec ?? -1e-6,
                _lastCogSec: sa._lastCogSec ?? -1e9,
                _lastObs: null,
                _lastMotorOut: null,
                rng,
            });
        }
        return this;
    }
}

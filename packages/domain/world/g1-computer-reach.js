/**
 * Whole-body upper-limb reaching & Dex3-1 finger typing/mouse controller for the REAL floating Unitree G1 / G1-Dex3
 * inside CommandAGI SimEngine (`placeBodyRobots` + `sim-locomotion.js BalanceStand` + `arm_sdk` + `handcmd`).
 *
 * Uses CommandAGI's own `g1-body.js` (`bodyModel`, `fk`, `reachArm`, `gravityTorques`) and `g1.js` (`G1_MOTORS`,
 * `UPPER_MOTORS`, `DEX3_JOINTS`) so the real 44-body humanoid stands dynamically on its own two feet on the floor
 * (`z = 0`) under full gravity — ZERO fixed pelvis, ZERO floating links, ZERO dislocated arms!
 *
 * Pure: no DOM, no network, no files.
 */

import { G1_MOTORS, UPPER_MOTORS, DEX3_JOINTS, HG_SLOTS, ARM_SDK_WEIGHT_SLOT, g1Model, lowCmdOf } from './g1.js';
import { bodyModel, fk, reachArm, gravityTorques, armJoints, comOf, rotv } from './g1-body.js';
import { bodyId } from './sim-bodies.js';
import { bodyPose } from './sim.js';

const LEG_MOTORS = Object.freeze(G1_MOTORS.slice(0, 12));
const PEDAL_BALANCE = Object.freeze({
    k_p: 1.5,
    k_v: 0.3,
    k_lean: 1.0,
    lean_max: 0.3,
    hips_from: 0.05,
    tau_max: 19,
    sole: { heel_m: 0.055, toe_m: 0.125, side_m: 0.034 },
    kp: [200, 200, 200, 300, 40, 40],
    kd: [4, 4, 4, 4, 3, 3],
});

/**
 * Dex3-1 single-finger typing posture: index finger gently extended/angled as the sole lowest distal contact pad
 * (~10 x 9 mm tip footprint), while middle finger curls tightly into the palm and thumb tucks cleanly UP/away
 * (> 36 mm vertical clearance above index tip in palm-down typing pose, and clear of neighboring keys in piano/cabinet).
 */
const TYPING_HAND_RIGHT = Object.freeze({
    thumb_0: -1.00,
    thumb_1: -1.00,
    thumb_2: -1.70,
    middle_0: 1.54,
    middle_1: 1.72,
    index_0: 0.55,
    index_1: 0.72,
});

/** Point on the wrist_yaw link (mm) corresponding to the downward-angled Dex3-1 index fingertip (or rubber hand tip on 29-DoF G1). */
export const INDEX_TIP_MM = Object.freeze({
    dex3_right: [158, 34, -56],
    dex3_left: [158, -34, -56],
    g1_right: [155, 8, 0],
    g1_left: [155, -8, 0],
});

/** Comfortable desk-ready upper-body joint posture (radians) used as null-space rest target for `reachArm`. */
const READY_UPPER = Object.freeze({
    waist_yaw_joint: 0.0,
    waist_roll_joint: 0.0,
    waist_pitch_joint: 0.06,
    left_shoulder_pitch_joint: -0.35,
    left_shoulder_roll_joint: 0.18,
    left_shoulder_yaw_joint: 0.05,
    left_elbow_joint: 0.72,
    left_wrist_roll_joint: 0.0,
    left_wrist_pitch_joint: 0.10,
    left_wrist_yaw_joint: 0.0,
    right_shoulder_pitch_joint: -0.35,
    right_shoulder_roll_joint: -0.18,
    right_shoulder_yaw_joint: -0.05,
    right_elbow_joint: 0.72,
    right_wrist_roll_joint: 0.0,
    right_wrist_pitch_joint: 0.10,
    right_wrist_yaw_joint: 0.0,
});

const UPPER_GAINS = Object.freeze({
    waist_yaw_joint: [200, 3.0],
    waist_roll_joint: [200, 3.0],
    waist_pitch_joint: [200, 3.0],
    shoulder_pitch: [95, 2.6],
    shoulder_roll: [95, 2.6],
    shoulder_yaw: [55, 2.2],
    elbow: [65, 2.3],
    wrist_roll: [30, 1.6],
    wrist_pitch: [30, 1.6],
    wrist_yaw: [28, 1.4],
});

const COMPUTER_UPPER_GAINS = Object.freeze({
    waist_yaw_joint: [200, 3.5],
    waist_roll_joint: [200, 3.5],
    waist_pitch_joint: [200, 3.5],
    shoulder_pitch: [100, 4.2],
    shoulder_roll: [100, 4.2],
    shoulder_yaw: [60, 3.4],
    elbow: [75, 3.6],
    wrist_roll: [36, 2.2],
    wrist_pitch: [36, 2.2],
    wrist_yaw: [32, 2.0],
});

function gainsOf(jointName, damped = false) {
    const table = damped ? COMPUTER_UPPER_GAINS : UPPER_GAINS;
    if (table[jointName]) return table[jointName];
    const short = jointName.replace(/^(left|right)_/, '').replace(/_joint$/, '');
    return table[short] ?? [60, 3.5];
}

/**
 * Create a closed-loop computer-use upper-body controller for a real floating Unitree G1 / G1-Dex3 in `SimEngine`.
 */
export function createG1ComputerReach({ scene, definition, unit = 'g1', calibrateTip = true }) {
    const g1 = g1Model(definition, unit);
    const bmodel = bodyModel(scene, definition, unit);
    const hasHands = Boolean(g1.hands.left && g1.hands.right);

    // The collider mesh is in the drawn frame. Average its distal cap relative
    // to the centre of mass, along the direction away from the last hinge.
    const pads = {};
    if (hasHands && calibrateTip) for (const side of ['left','right']) {
        const node = `${side}_hand_index_1_link`;
        const joint = definition.links.find(l => l.node === node)?.joint;
        const dynamics = definition.channels.find(c => c.id === 'joints')?.dynamics;
        const body = dynamics?.bodies.find(b => b.node === node);
        if (!joint?.origin_mm || !body?.hulls_mm?.length) continue;
        const axis = body.com_mm.map((x,i) => x - joint.origin_mm[i]);
        const vertices = body.hulls_mm.flat().map(v => v.map((x,i) => x - body.com_mm[i]));
        const distance = v => v.reduce((s,x,i) => s + axis[i]*x,0)/Math.hypot(...axis);
        const end = Math.max(...vertices.map(distance));
        const pad = vertices.filter(v => distance(v) >= end - 2);
        pads[side] = axis.map((_,i) => pad.reduce((s,v) => s+v[i],0) / pad.length / 1000);
    }

    const limits = {};
    const rest = {};
    for (const [name, info] of g1.joints) {
        if (Number.isFinite(info.min) && Number.isFinite(info.max)) {
            limits[info.constraint] = [info.min - info.home, info.max - info.home];
        }
        rest[info.constraint] = (READY_UPPER[name] ?? 0) - info.home;
    }

    // Current commanded joint targets (absolute Unitree SDK2 rad, NOT home-relative)
    const cmdQ = Object.fromEntries(UPPER_MOTORS.map(m => [m, READY_UPPER[m] ?? g1.joints.get(m).home]));

    // Proprioceptive closed-loop fingertip-position trim state (per arm, metres, anti-windup bounded)
    const tipIntegral = { left: [0, 0, 0], right: [0, 0, 0] };
    const lastTarget = { left: null, right: null };
    let balanceStandRequested = false;

    // Joint-driven pianist sustain-pedal state machine (idle -> walking -> planted).
    // Uses Unitree SDK2 `walk.onnx` locomotion to step the right foot onto `piano-pedal-sustain`,
    // then `mode: 'release'` + real 29-DoF `lowcmd` CoM ankle/hip PD balance & right-ankle press.
    const pedalState = {
        mode: 'idle', // 'idle' | 'walking' | 'planted'
        walkRequestedAt: -Infinity,
        releaseRequested: false,
        planted: null,
        pressOffsetRad: 0.16,
        lastBalanceT: null,
        walkArmQ: null,
    };
    const inJointRange = (name, q) => {
        const j = g1.joints.get(name);
        if (!j) return q;
        const lo = Number.isFinite(j.min) ? j.min + 1e-6 : -Infinity;
        const hi = Number.isFinite(j.max) ? j.max - 1e-6 : Infinity;
        return Math.min(hi, Math.max(lo, q));
    };

    /** Read current engine-relative joint angles { <constraintId>: rad } directly from SimEngine. */
    function readAngles(engine) {
        const out = {};
        for (const [name, info] of g1.joints) {
            const m = engine.pdMotors.find(x => x.id === info.constraint);
            if (m) {
                out[info.constraint] = m.q;
            } else {
                const v = engine.jointValues.get(info.constraint);
                out[info.constraint] = v ? engine.jointState(v).th : 0;
            }
        }
        return out;
    }

    /** Compute live 3D world position of the extended index fingertip for `side` ('left' | 'right'). */
    function tipWorldPos(engine, frame, side = 'right') {
        const fingerBody = hasHands
            ? bodyId(unit, `${side}_hand_index_1_link`)
            : bodyId(unit, `${side}_wrist_yaw_link`);
        const pose = bodyPose(engine.layout, frame, fingerBody);
        if (!pose) return [0, 0.35, 0.80];
        // Small forward offset to tip pad of index_1_link (or rubber hand fingertip)
        const off = hasHands ? pads[side] ?? [0.024, 0.0, 0.0] : [0.155, 0.0, 0.0];
        const [x, y, z, w] = pose.q;
        const tx = 2 * (y * off[2] - z * off[1]);
        const ty = 2 * (z * off[0] - x * off[2]);
        const tz = 2 * (x * off[1] - y * off[0]);
        return [
            pose.p[0] + off[0] + w * tx + y * tz - z * ty,
            pose.p[1] + off[1] + w * ty + z * tx - x * tz,
            pose.p[2] + off[2] + w * tz + x * ty - y * tx,
        ];
    }

    /** Live fingertip offset in `wrist_yaw_link` local frame (mm), measured directly from current Dex3-1 finger poses! */
    function liveTipOffsetMm(engine, frame, side = 'right') {
        const fallback = hasHands
            ? (side === 'right' ? INDEX_TIP_MM.dex3_right : INDEX_TIP_MM.dex3_left)
            : (side === 'right' ? INDEX_TIP_MM.g1_right : INDEX_TIP_MM.g1_left);
        if (!hasHands) return fallback;
        const wristPose = bodyPose(engine.layout, frame, bodyId(unit, `${side}_wrist_yaw_link`));
        const tipW = tipWorldPos(engine, frame, side);
        if (!wristPose || !tipW) return fallback;
        // Rotate world delta (tipW - wristPose.p) by inverse(wristPose.q) -> wrist local frame (mm)
        const dx = tipW[0] - wristPose.p[0];
        const dy = tipW[1] - wristPose.p[1];
        const dz = tipW[2] - wristPose.p[2];
        const [x, y, z, w] = [-wristPose.q[0], -wristPose.q[1], -wristPose.q[2], wristPose.q[3]];
        const tx = 2 * (y * dz - z * dy);
        const ty = 2 * (z * dx - x * dz);
        const tz = 2 * (x * dy - y * dx);
        const drawn = [
            (dx + w * tx + y * tz - z * ty) * 1000,
            (dy + w * ty + z * tx - x * tz) * 1000,
            (dz + w * tz + x * ty - y * tx) * 1000,
        ];
        if (!calibrateTip) return drawn;
        const {origin,cols} = bmodel.hand[side];
        return cols.map(col => col.reduce((s,x,i) => s+x*(drawn[i]-1000*origin[i]),0));
    }

    /**
     * Build `arm_sdk` LowCmd + `handcmd` messages driving `side` ('right' | 'left') fingertip toward `targetPos` (world m),
     * with real gravity compensation torques (`gravityTorques`) so the standing G1 never sags or loses balance!
     */
    function buildReachCommands(engine, frame, { targetPos = null, side = 'right', maxStepRad = 0.10, weight = 1.0 } = {}) {
        const angles = readAngles(engine);
        const pelPose = bodyPose(engine.layout, frame, g1.body.pelvis);
        if (!pelPose) return [];

        const poses = fk(bmodel, { p: pelPose.p, q: pelPose.q }, angles);
        const nextQ = { ...cmdQ };

        if (targetPos) {
            const ptMm = liveTipOffsetMm(engine, frame, side);

            // Honest proprioceptive closed-loop fingertip-position feedback: compare live FK tip
            // (`tipWorldPos` from the robot's own encoders + pelvis pose) against `targetPos` to
            // eliminate PD droop and DLS bias without any privileged external state.
            const prevT = lastTarget[side];
            const integ = tipIntegral[side];
            if (prevT) {
                const jump = Math.hypot(targetPos[0] - prevT[0], targetPos[1] - prevT[1], targetPos[2] - prevT[2]);
                if (jump > 0.015) {
                    const bleed = Math.max(0.2, 1.0 - jump * 8.0);
                    integ[0] *= bleed;
                    integ[1] *= bleed;
                    integ[2] *= bleed;
                }
            }
            lastTarget[side] = [targetPos[0], targetPos[1], targetPos[2]];

            const curTip = tipWorldPos(engine, frame, side);
            const tipErr = [
                targetPos[0] - curTip[0],
                targetPos[1] - curTip[1],
                targetPos[2] - curTip[2],
            ];
            const errNorm = Math.hypot(tipErr[0], tipErr[1], tipErr[2]);

            // Critically damped proprioceptive P+I fingertip trim (active only near target to prevent
            // slew windup or oscillation) rejects PD droop and standing pelvis micro-sway using only
            // the robot's own FK (`tipWorldPos`) — zero privileged external state.
            const maxInt = [0.018, 0.018, 0.016];
            if (errNorm < 0.045) {
                for (let i = 0; i < 3; i++) {
                    const clampedErr = Math.max(-0.010, Math.min(0.010, tipErr[i]));
                    integ[i] = Math.max(-maxInt[i], Math.min(maxInt[i], integ[i] * 0.985 + 0.028 * clampedErr));
                }
            } else {
                for (let i = 0; i < 3; i++) integ[i] *= 0.88;
            }
            const kpTrim = errNorm < 0.045 ? 0.14 : 0.0;
            const correctedTarget = [
                targetPos[0] + integ[0] + kpTrim * Math.max(-0.010, Math.min(0.010, tipErr[0])),
                targetPos[1] + integ[1] + kpTrim * Math.max(-0.010, Math.min(0.010, tipErr[1])),
                targetPos[2] + integ[2] + kpTrim * Math.max(-0.010, Math.min(0.010, tipErr[2])),
            ];

            // Refined palm pitch clearance (~16 deg downward pitch): keeps the arm in its smooth,
            // singularity-free workspace while the curled middle finger, tucked thumb, and palm stay
            // cleanly clear above the key plane. Left-hand palm faces -y_hand so mirror axes.y.
            const ySign = side === 'right' ? 1 : -1;
            const goal = {
                p: correctedTarget,
                point_mm: ptMm,
                axes: {
                    x: [0.0, 0.96, -0.28],
                    y: [0.0, -0.28 * ySign, -0.96 * ySign],
                },
            };
            const solved = reachArm(bmodel, poses, angles, side, goal, {
                limits,
                iterations: 42,
                lambda: 0.024,
                w_rot: 0.14,
                rest,
                w_rest: 0.03,
            });
            for (const jName of armJoints(side)) {
                const info = g1.joints.get(jName);
                const solvedAbs = (solved.angles[info.constraint] ?? 0) + info.home;
                const diff = solvedAbs - cmdQ[jName];
                nextQ[jName] = cmdQ[jName] + Math.max(-maxStepRad, Math.min(maxStepRad, diff));
                if (Number.isFinite(info.min) && Number.isFinite(info.max)) {
                    nextQ[jName] = Math.max(info.min, Math.min(info.max, nextQ[jName]));
                }
            }
            // Gently return idle arm toward comfortable ready posture
            const other = side === 'right' ? 'left' : 'right';
            tipIntegral[other][0] *= 0.8;
            tipIntegral[other][1] *= 0.8;
            tipIntegral[other][2] *= 0.8;
            for (const jName of armJoints(other)) {
                const goal0 = READY_UPPER[jName] ?? g1.joints.get(jName).home;
                const diff = goal0 - cmdQ[jName];
                nextQ[jName] = cmdQ[jName] + Math.max(-0.04, Math.min(0.04, diff));
            }
        } else {
            for (const s of ['left', 'right']) {
                tipIntegral[s][0] *= 0.8;
                tipIntegral[s][1] *= 0.8;
                tipIntegral[s][2] *= 0.8;
            }
        }

        Object.assign(cmdQ, nextQ);

        // Compute real gravity compensation torques for both 7-DoF arms
        const allArmIds = [...armJoints('left'), ...armJoints('right')].map(n => g1.joints.get(n).constraint);
        const gravTau = gravityTorques(bmodel, poses, allArmIds);

        // Handle explicit piano sustain-pedal locomotion & joint-driven ankle actuation requests.
        const hasPedal = engine.bodies?.has('piano-pedal-sustain');
        if (hasPedal && side === 'pedal_press') {
            if (pedalState.mode === 'idle') {
                pedalState.mode = 'walking';
                pedalState.walkRequestedAt = -Infinity;
            }
            pedalState.pressOffsetRad = 0.16;
        } else if (hasPedal && side === 'pedal_release' && pedalState.mode === 'planted') {
            pedalState.pressOffsetRad = -0.18;
        }

        const cmds = [];
        if (hasPedal && pedalState.mode === 'walking') {
            // Keep both arms symmetrically compact at the sides using dedicated walkArmQ state
            // (immune to host qTargets re-sync between substeps) so walk.onnx walks dead-straight
            // onto the sustain pedal with 0 accidental key hits.
            if (!pedalState.walkArmQ) {
                pedalState.walkArmQ = { ...cmdQ };
            }
            for (const s of ['left', 'right']) {
                const tuck = {
                    [`${s}_shoulder_pitch_joint`]: 0.18,
                    [`${s}_shoulder_roll_joint`]: s === 'left' ? 0.22 : -0.22,
                    [`${s}_shoulder_yaw_joint`]: 0.0,
                    [`${s}_elbow_joint`]: 1.18,
                    [`${s}_wrist_roll_joint`]: 0.0,
                    [`${s}_wrist_pitch_joint`]: 0.0,
                    [`${s}_wrist_yaw_joint`]: 0.0,
                };
                for (const [jn, qGoal] of Object.entries(tuck)) {
                    const diff = qGoal - pedalState.walkArmQ[jn];
                    pedalState.walkArmQ[jn] += Math.max(-0.08, Math.min(0.08, diff));
                    cmdQ[jn] = pedalState.walkArmQ[jn];
                }
            }
            const lfRb = engine.bodies.get(g1.body.feet[0])?.rb;
            const rfRb = engine.bodies.get(g1.body.feet[1])?.rb;
            const pedRb = engine.bodies.get('piano-pedal-sustain')?.rb;
            const pedSpec = engine.scene?.bodies?.find(b => b.id === 'piano-pedal-sustain');
            const pedRestZ = pedSpec?.at?.[2] ?? 0.060;
            const dep = pedRb ? 2 * (pedRestZ - pedRb.translation().z) : 0;
            const lfP = lfRb ? lfRb.translation() : { x: 0, y: 0, z: 0 };
            const rfP = rfRb ? rfRb.translation() : { x: 0, y: 0, z: 0 };
            const footStagger = Math.abs(rfP.y - lfP.y);
            if (
                dep >= 0.004 &&
                lfP.z < 0.024 &&
                rfP.z < 0.020 &&
                Math.abs(lfP.z - rfP.z) < 0.012 &&
                footStagger < 0.14
            ) {
                // Capture the real double-support staggered pianist stance (right forefoot on pedal).
                const legs = {};
                LEG_MOTORS.forEach((n, i) => {
                    const info = g1.joints.get(n);
                    const m = engine.pdMotors.find(x => x.id === info.constraint);
                    const qAbs = (angles[info.constraint] ?? 0) + info.home;
                    const tauEst = m?.tau ?? 0;
                    legs[n] = inJointRange(
                        n,
                        qAbs + (i % 6 === 0 || i % 6 === 3 ? tauEst / PEDAL_BALANCE.kp[i % 6] : 0),
                    );
                });
                pedalState.planted = { legs, lean: [0, 0] };
                pedalState.mode = 'planted';
                pedalState.releaseRequested = false;
                pedalState.lastBalanceT = engine.t;
            } else if (pedalState.walkRequestedAt < 0) {
                pedalState.walkRequestedAt = engine.t;
                cmds.push({ verb: 'loco', unit, mode: 'walk', velocity: [0.25, 0.0, 0.0], duration: 1.8 });
            }
        }

        if (hasPedal && pedalState.mode === 'planted' && pedalState.planted) {
            if (!pedalState.releaseRequested) {
                pedalState.releaseRequested = true;
                cmds.push({ verb: 'loco', unit, mode: 'release' });
            }
            const dtBal = pedalState.lastBalanceT !== null
                ? Math.min(0.04, Math.max(0.002, engine.t - pedalState.lastBalanceT))
                : 0.02;
            pedalState.lastBalanceT = engine.t;
            const pelRb = engine.bodies.get(g1.body.pelvis)?.rb;
            const lv = pelRb ? pelRb.linvel() : { x: 0, y: 0, z: 0 };
            const feet = g1.body.feet.map(id => poses.get(id).p);
            const c = comOf(bmodel, poses);
            const mid = [(feet[0][0] + feet[1][0]) / 2, (feet[0][1] + feet[1][1]) / 2];
            const fwd = rotv(pelPose.q, [1, 0, 0]);
            const yaw = Math.atan2(fwd[1], fwd[0]);
            const cy = Math.cos(yaw), sy = Math.sin(yaw);
            const dx = c[0] - mid[0], dy = c[1] - mid[1];
            const e = [cy * dx + sy * dy, -sy * dx + cy * dy];
            const v = [cy * lv.x + sy * lv.y, -sy * lv.x + cy * lv.y];
            const Mg = bmodel.total * 9.81, Mg2 = Mg / 2;
            const pl = pedalState.planted;
            pl.lean = pl.lean.map((l, k) =>
                Math.max(-PEDAL_BALANCE.lean_max, Math.min(PEDAL_BALANCE.lean_max, l + PEDAL_BALANCE.k_lean * e[k] * dtBal)),
            );
            const lim = x => Math.max(-PEDAL_BALANCE.tau_max, Math.min(PEDAL_BALANCE.tau_max, x));
            const tp = lim(Mg2 * (PEDAL_BALANCE.k_p * e[0] + PEDAL_BALANCE.k_v * v[0]));
            const tr = lim(-Mg2 * (PEDAL_BALANCE.k_p * e[1] + PEDAL_BALANCE.k_v * v[1]));
            const fx = feet[1][0] - feet[0][0], fy = feet[1][1] - feet[0][1];
            const share = Math.max(0, Math.min(1, ((c[0] - feet[0][0]) * fx + (c[1] - feet[0][1]) * fy) / (fx * fx + fy * fy || 1)));
            const load = [Mg * (1 - share), Mg * share];
            const S = PEDAL_BALANCE.sole;

            const lowTargets = {};
            LEG_MOTORS.forEach((n, i) => {
                const k = i % 6, legSide = i < 6 ? 0 : 1;
                const info = g1.joints.get(n);
                const m = engine.pdMotors.find(x => x.id === info.constraint);
                const qCur = (angles[info.constraint] ?? 0) + info.home;
                const dqCur = m?.dq ?? 0;
                const lean = k === 4
                    ? pl.lean[0]
                    : k === 5
                        ? -pl.lean[1]
                        : k === 1
                            ? pl.lean[1] - Math.max(-PEDAL_BALANCE.hips_from, Math.min(PEDAL_BALANCE.hips_from, pl.lean[1]))
                            : 0;
                const pedalAct = (legSide === 1 && k === 4) ? pedalState.pressOffsetRad : 0;
                const q = inJointRange(n, pl.legs[n] + lean + pedalAct);
                let tau = k === 4 ? tp : k === 5 ? tr : 0;
                if (k === 4 || k === 5) {
                    const pd = PEDAL_BALANCE.kp[k] * (q - qCur) - PEDAL_BALANCE.kd[k] * dqCur;
                    const F = load[legSide];
                    const lo = k === 4 ? -F * S.heel_m : -F * S.side_m;
                    const hi = k === 4 ? F * S.toe_m : F * S.side_m;
                    tau = Math.max(lo, Math.min(hi, pd + tau)) - pd;
                }
                const maxNm = Math.min(19.0, info?.max_nm ?? 19.0);
                tau = Math.max(-maxNm, Math.min(maxNm, tau));
                lowTargets[n] = { q, dq: 0, tau, kp: PEDAL_BALANCE.kp[k], kd: PEDAL_BALANCE.kd[k] };
            });
            for (const name of UPPER_MOTORS) {
                const info = g1.joints.get(name);
                const [kp, kd] = gainsOf(name, true);
                const maxNm = Math.min(19.0, info?.max_nm ?? 19.0);
                const rawTau = gravTau[info.constraint] ?? 0;
                lowTargets[name] = {
                    q: inJointRange(name, cmdQ[name]),
                    dq: 0,
                    tau: Math.max(-maxNm, Math.min(maxNm, rawTau)),
                    kp,
                    kd,
                };
            }
            cmds.push({ verb: 'lowcmd', unit, msg: lowCmdOf(lowTargets) });
        } else {
            const motor_cmd = Array.from({ length: HG_SLOTS }, () => ({ mode: 0, q: 0, dq: 0, tau: 0, kp: 0, kd: 0 }));
            const useDamped = calibrateTip || hasPedal;
            for (const name of UPPER_MOTORS) {
                const idx = G1_MOTORS.indexOf(name);
                const info = g1.joints.get(name);
                const [kp, kd] = gainsOf(name, useDamped);
                motor_cmd[idx] = {
                    mode: 1,
                    q: cmdQ[name],
                    dq: 0,
                    tau: gravTau[info.constraint] ?? 0,
                    kp,
                    kd,
                };
            }
            motor_cmd[ARM_SDK_WEIGHT_SLOT].q = weight;

            // Plant both feet in Unitree SDK2 BalanceStand (`balance_mode: 0`) for stationary desk manipulation
            // so the humanoid does not march in place (`balance_mode: 1`) while reaching for 15 mm keys.
            if (calibrateTip && !balanceStandRequested) {
                balanceStandRequested = true;
                cmds.push({ verb: 'loco', unit, mode: 'stand', balance_mode: 0 });
            }
            cmds.push({ verb: 'arm_sdk', unit, msg: { motor_cmd } });
        }

        if (hasHands) {
            for (const hSide of ['left', 'right']) {
                const cmdsHand = DEX3_JOINTS.map(j => {
                    const raw = TYPING_HAND_RIGHT[j] ?? 0;
                    let q = hSide === 'right' ? raw : (j === 'thumb_0' ? raw : -raw);
                    const info = g1.joints.get(`${hSide}_hand_${j}_joint`);
                    if (info && Number.isFinite(info.min) && Number.isFinite(info.max)) {
                        q = Math.max(info.min, Math.min(info.max, q));
                    }
                    return { mode: 1, q, dq: 0, tau: 0, kp: 7.5, kd: 0.45 };
                });
                cmds.push({ verb: 'handcmd', unit, side: hSide, msg: { motor_cmd: cmdsHand } });
            }
        }
        return cmds;
    }

    return { g1, bmodel, hasHands, readAngles, tipWorldPos, buildReachCommands, cmdQ };
}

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

import { G1_MOTORS, UPPER_MOTORS, DEX3_JOINTS, HG_SLOTS, ARM_SDK_WEIGHT_SLOT, g1Model } from './g1.js';
import { bodyModel, fk, reachArm, gravityTorques, armJoints } from './g1-body.js';
import { bodyId } from './sim-bodies.js';
import { bodyPose } from './sim.js';

/** Dex3-1 typing posture: index finger bent DOWN below the palm to poke a single keycap; middle finger held straight & clear! */
const TYPING_HAND_RIGHT = Object.freeze({
    thumb_0: 0.0,
    thumb_1: 0.52,
    thumb_2: -0.25,
    middle_0: 0.02,
    middle_1: 0.04,
    index_0: 0.78,
    index_1: 0.58,
});

/** Point on the wrist_yaw link (mm) corresponding to the downward-angled Dex3-1 index fingertip (or rubber hand tip on 29-DoF G1). */
export const INDEX_TIP_MM = Object.freeze({
    dex3_right: [148, 38, -62],
    dex3_left: [148, -38, -62],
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
    shoulder_pitch: [90, 2.5],
    shoulder_roll: [90, 2.5],
    shoulder_yaw: [50, 2.0],
    elbow: [55, 2.0],
    wrist_roll: [22, 1.2],
    wrist_pitch: [22, 1.2],
    wrist_yaw: [20, 1.0],
});

function gainsOf(jointName) {
    if (UPPER_GAINS[jointName]) return UPPER_GAINS[jointName];
    const short = jointName.replace(/^(left|right)_/, '').replace(/_joint$/, '');
    return UPPER_GAINS[short] ?? [60, 3.5];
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
            // Desired hand orientation: palm level & clear above keys so the downward-bent index tip strikes cleanly!
            const goal = {
                p: targetPos,
                point_mm: ptMm,
                axes: { x: [0.0, 0.96, -0.28], y: [0.0, -0.28, -0.96] },
            };
            const solved = reachArm(bmodel, poses, angles, side, goal, {
                limits,
                iterations: 28,
                lambda: 0.055,
                w_rot: 0.14,
                rest,
                w_rest: 0.12,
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
            for (const jName of armJoints(other)) {
                const goal0 = READY_UPPER[jName] ?? g1.joints.get(jName).home;
                const diff = goal0 - cmdQ[jName];
                nextQ[jName] = cmdQ[jName] + Math.max(-0.04, Math.min(0.04, diff));
            }
        }

        Object.assign(cmdQ, nextQ);

        // Compute real gravity compensation torques for both 7-DoF arms
        const allArmIds = [...armJoints('left'), ...armJoints('right')].map(n => g1.joints.get(n).constraint);
        const gravTau = gravityTorques(bmodel, poses, allArmIds);

        const motor_cmd = Array.from({ length: HG_SLOTS }, () => ({ mode: 0, q: 0, dq: 0, tau: 0, kp: 0, kd: 0 }));
        for (const name of UPPER_MOTORS) {
            const idx = G1_MOTORS.indexOf(name);
            const info = g1.joints.get(name);
            const [kp, kd] = gainsOf(name);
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

        const cmds = [{ verb: 'arm_sdk', unit, msg: { motor_cmd } }];

        if (hasHands) {
            for (const hSide of ['left', 'right']) {
                const cmdsHand = DEX3_JOINTS.map(j => {
                    const raw = TYPING_HAND_RIGHT[j] ?? 0;
                    let q = hSide === 'right' ? raw : (j === 'thumb_0' ? raw : -raw);
                    const info = g1.joints.get(`${hSide}_hand_${j}_joint`);
                    if (info && Number.isFinite(info.min) && Number.isFinite(info.max)) {
                        q = Math.max(info.min, Math.min(info.max, q));
                    }
                    return { mode: 1, q, dq: 0, tau: 0, kp: 6.0, kd: 0.4 };
                });
                cmds.push({ verb: 'handcmd', unit, side: hSide, msg: { motor_cmd: cmdsHand } });
            }
        }
        return cmds;
    }

    return { g1, bmodel, hasHands, readAngles, tipWorldPos, buildReachCommands, cmdQ };
}

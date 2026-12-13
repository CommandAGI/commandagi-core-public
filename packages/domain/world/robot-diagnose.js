/**
 * Automatic Robot Run Error Diagnoser (pure).
 *
 * Inspects any recorded physical or digital-twin run — simulation frames (`fields`, `frames`), hardware channel
 * telemetry (`records` with joint states, torques/currents, contacts, faults), commands, and optional twin-vs-real
 * trajectory comparison — and pinpoints concrete failure modes with exact timestamps, joint/body IDs, measured
 * magnitudes vs thresholds, severity, and root-cause summaries:
 *   1. `collision`        — arm-to-arm / arm-to-environment collisions, bench/table strikes, motion stalls
 *   2. `torque_spike`     — torque (Nm) or motor current (A) limit breaches and sudden transient spikes
 *   3. `grasp_slip`       — mid-carry dropped payloads, hard set-down impacts, missed grasps
 *   4. `joint_violation`  — joint position limit, angular velocity, and jerk violations
 *   5. `twin_divergence`  — digital twin vs real environment spatial (mm) and joint (rad) divergence
 */
import { discoverJointsInFields, discoverRobotsInFields } from './robot-trajectories.js';

export const DEFAULT_DIAGNOSE_LIMITS = Object.freeze({
    maxJointVelRadS: 4.5,
    maxJointJerkRadS3: 600,
    maxTorqueNm: 45,
    maxCurrentA: 8,
    torqueSpikeRatio: 2.5,
    stallVelEpsRadS: 0.02,
    stallCmdErrorRad: 0.12,
    stallMinDurationS: 0.25,
    dropImpactN: 0.5,
    tableMarginM: 0.001,
    contactForceN: 20,
    twinSpatialDivergenceMm: 8,
    twinJointDivergenceRad: 0.08,
    graspMissOffsetMm: 25,
});

const finite = x => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 4) => {
    const f = 10 ** d;
    return Math.round(x * f) / f;
};
const SEVERITY_RANK = Object.freeze({ critical: 3, error: 2, warning: 1 });

function median(xs) {
    if (!xs.length) return 0;
    const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Diagnose a recorded physical or digital-twin run.
 *
 * @returns {{
 *   runId: string | null,
 *   robotId: string,
 *   status: 'healthy' | 'degraded' | 'failed',
 *   score: number,
 *   counts: { critical: number, error: number, warning: number, total: number },
 *   byCategory: Record<string, number>,
 *   primaryRootCause: string | null,
 *   summary: string,
 *   findings: Array<object>
 * }}
 */
export function diagnoseRobotRun({
    runId = null,
    robotId = null,
    fields = null,
    frames = null,
    records = null,
    commands = null,
    twinCompare = null,
    limits = {},
    jointLimits = {},
    torqueLimits = {},
    benchTopM = null,
    cubeMassKg = 0.03,
    payloadBody = 'cube',
} = {}) {
    const cfg = { ...DEFAULT_DIAGNOSE_LIMITS, ...limits };
    const findings = [];
    let nextId = 1;
    const add = f => findings.push({ id: `diag-${String(nextId++).padStart(3, '0')}`, ...f });

    const id = robotId ?? (Array.isArray(fields) ? discoverRobotsInFields(fields)[0] : null) ?? 'arm';

    if (Array.isArray(fields) && Array.isArray(frames) && frames.length) {
        diagnoseSimFrames({ fields, frames, robotId: id, commands: commands ?? [], cfg, jointLimits, torqueLimits, benchTopM, cubeMassKg, payloadBody, add });
    }
    if (Array.isArray(records) && records.length) {
        diagnoseChannelRecords({ records, robotId: id, cfg, jointLimits, torqueLimits, add });
    }
    if (twinCompare && Array.isArray(twinCompare.series)) {
        diagnoseTwinDivergence({ twinCompare, robotId: id, cfg, add });
    }

    findings.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || ((a.atS ?? 0) - (b.atS ?? 0)));

    const counts = { critical: 0, error: 0, warning: 0, total: findings.length };
    const byCategory = { collision: 0, torque_spike: 0, grasp_slip: 0, joint_violation: 0, twin_divergence: 0 };
    for (const f of findings) {
        counts[f.severity] = (counts[f.severity] ?? 0) + 1;
        byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
    }

    const status = counts.critical > 0 || counts.error > 0 ? 'failed' : counts.warning > 0 ? 'degraded' : 'healthy';
    const penalty = counts.critical * 40 + counts.error * 22 + counts.warning * 8;
    const score = Math.max(0, 100 - penalty);
    const primary = findings[0] ?? null;
    const summary = !findings.length
        ? `Run ${runId ?? 'session'} is healthy: no collisions, torque spikes, grasp slips, joint violations, or twin divergence detected.`
        : `Detected ${findings.length} issue(s) (${counts.critical} critical, ${counts.error} error, ${counts.warning} warning). Primary: ${primary.summary}`;

    return {
        runId,
        robotId: id,
        status,
        score,
        counts,
        byCategory,
        primaryRootCause: primary ? primary.rootCause : null,
        summary,
        findings,
    };
}

function diagnoseSimFrames({ fields, frames, robotId, commands, cfg, jointLimits, torqueLimits, benchTopM, cubeMassKg, payloadBody, add }) {
    const col = name => fields.indexOf(name);
    const tCol = col('t');
    const timeAt = i => (tCol >= 0 && finite(frames[i][tCol]) ? frames[i][tCol] : i / 60);
    const joints = discoverJointsInFields(fields, robotId);

    // 1. Table / bench strike (environment collision)
    const tz = col(`robot.${robotId}.tool.z`);
    if (tz >= 0 && finite(benchTopM)) {
        let worstDepth = 0, worstIdx = -1;
        for (let i = 0; i < frames.length; i++) {
            const depth = benchTopM - frames[i][tz];
            if (depth > worstDepth) { worstDepth = depth; worstIdx = i; }
        }
        if (worstDepth > cfg.tableMarginM) {
            const depthMm = round(worstDepth * 1000, 2);
            add({
                category: 'collision',
                severity: worstDepth > 0.005 ? 'critical' : 'error',
                atS: round(timeAt(worstIdx), 4),
                frameIndex: worstIdx,
                robotId,
                body: 'bench',
                metric: 'table_penetration_mm',
                measured: depthMm,
                threshold: round(cfg.tableMarginM * 1000, 2),
                unit: 'mm',
                summary: `End-effector struck bench surface by ${depthMm} mm at t=${round(timeAt(worstIdx), 2)}s`,
                rootCause: 'Approach/grasp Z height went below the bench plane (environment collision).',
            });
        }
    }

    // 2. Contact / collision fields in sim frames (`contact.<name>.force` or `robot.<id>.collision`)
    for (let c = 0; c < fields.length; c++) {
        const fName = fields[c];
        if (!(/collision|contact.*force/i.test(fName))) continue;
        let peak = 0, peakIdx = -1;
        for (let i = 0; i < frames.length; i++) {
            const v = frames[i][c];
            if (finite(v) && v > peak) { peak = v; peakIdx = i; }
        }
        const isFlag = /collision/i.test(fName);
        const thresh = isFlag ? 0.5 : cfg.contactForceN;
        if (peak > thresh) {
            add({
                category: 'collision',
                severity: 'critical',
                atS: round(timeAt(peakIdx), 4),
                frameIndex: peakIdx,
                robotId,
                body: fName,
                metric: fName,
                measured: round(peak, 3),
                threshold: thresh,
                unit: isFlag ? 'bool' : 'N',
                summary: `Collision detected on ${fName} (${round(peak, 2)}${isFlag ? '' : ' N'}) at t=${round(timeAt(peakIdx), 2)}s`,
                rootCause: `Arm-to-arm or arm-to-environment contact exceeded safety bound on ${fName}.`,
            });
        }
    }

    // 3. Joint limits, velocities, jerk, and torque fields in sim frames
    for (const j of joints) {
        const qCol = col(`robot.${robotId}.${j}.q`);
        if (qCol < 0) continue;
        const lim = jointLimits[j];
        let posBreach = null, peakVel = 0, peakVelIdx = -1, peakJerk = 0, peakJerkIdx = -1;

        for (let i = 0; i < frames.length; i++) {
            const q = frames[i][qCol];
            if (!finite(q)) continue;
            if (lim) {
                const overHi = finite(lim.max) && q > lim.max ? q - lim.max : 0;
                const underLo = finite(lim.min) && q < lim.min ? lim.min - q : 0;
                const mag = Math.max(overHi, underLo);
                if (mag > 0 && (!posBreach || mag > posBreach.mag)) {
                    posBreach = { mag, q, bound: overHi > 0 ? lim.max : lim.min, idx: i };
                }
            }
            if (i >= 1) {
                const dt = timeAt(i) - timeAt(i - 1);
                if (dt > 1e-6) {
                    const vel = Math.abs((q - frames[i - 1][qCol]) / dt);
                    if (vel > peakVel) { peakVel = vel; peakVelIdx = i; }
                }
            }
            if (i >= 3) {
                const dt = timeAt(i) - timeAt(i - 1);
                if (dt > 1e-6) {
                    const j3 = Math.abs((frames[i][qCol] - 3 * frames[i - 1][qCol] + 3 * frames[i - 2][qCol] - frames[i - 3][qCol]) / (dt ** 3));
                    if (j3 > peakJerk) { peakJerk = j3; peakJerkIdx = i; }
                }
            }
        }

        if (posBreach) {
            add({
                category: 'joint_violation',
                severity: posBreach.mag > 0.1 ? 'critical' : 'error',
                atS: round(timeAt(posBreach.idx), 4),
                frameIndex: posBreach.idx,
                robotId,
                joint: j,
                metric: 'joint_position_rad',
                measured: round(posBreach.q, 4),
                threshold: round(posBreach.bound, 4),
                unit: 'rad',
                summary: `Joint ${j} exceeded limit (${round(posBreach.q, 3)} rad vs bound ${round(posBreach.bound, 3)} rad) at t=${round(timeAt(posBreach.idx), 2)}s`,
                rootCause: `Joint ${j} was commanded outside its mechanical travel envelope.`,
            });
        }
        const maxVel = finite(lim?.maxVelocity) ? lim.maxVelocity : cfg.maxJointVelRadS;
        if (peakVel > maxVel && peakVelIdx >= 0) {
            add({
                category: 'joint_violation',
                severity: peakVel > maxVel * 1.5 ? 'error' : 'warning',
                atS: round(timeAt(peakVelIdx), 4),
                frameIndex: peakVelIdx,
                robotId,
                joint: j,
                metric: 'joint_velocity_rad_s',
                measured: round(peakVel, 3),
                threshold: round(maxVel, 3),
                unit: 'rad/s',
                summary: `Joint ${j} velocity spiked to ${round(peakVel, 2)} rad/s (limit ${round(maxVel, 2)}) at t=${round(timeAt(peakVelIdx), 2)}s`,
                rootCause: `Abrupt setpoint step or under-smoothed trajectory caused ${j} overspeed.`,
            });
        }
        if (peakJerk > cfg.maxJointJerkRadS3 && peakJerkIdx >= 0) {
            add({
                category: 'joint_violation',
                severity: 'warning',
                atS: round(timeAt(peakJerkIdx), 4),
                frameIndex: peakJerkIdx,
                robotId,
                joint: j,
                metric: 'joint_jerk_rad_s3',
                measured: round(peakJerk, 1),
                threshold: cfg.maxJointJerkRadS3,
                unit: 'rad/s^3',
                summary: `Joint ${j} experienced high jerk (${round(peakJerk, 0)} rad/s³) at t=${round(timeAt(peakJerkIdx), 2)}s`,
                rootCause: `Discontinuous waypoint transitions on joint ${j}; increase trajectory smoothing/blending.`,
            });
        }

        // Torque column if present (`robot.<id>.<joint>.tau` or `.torque`)
        const tauCol = col(`robot.${robotId}.${j}.tau`) >= 0 ? col(`robot.${robotId}.${j}.tau`) : col(`robot.${robotId}.${j}.torque`);
        if (tauCol >= 0) {
            const vals = frames.map(f => Math.abs(f[tauCol])).filter(finite);
            const med = Math.max(0.5, median(vals));
            const limNm = finite(torqueLimits[j]) ? torqueLimits[j] : cfg.maxTorqueNm;
            let peak = 0, peakIdx = -1;
            for (let i = 0; i < frames.length; i++) {
                const v = Math.abs(frames[i][tauCol]);
                if (finite(v) && v > peak) { peak = v; peakIdx = i; }
            }
            if (peak > limNm || peak > med * cfg.torqueSpikeRatio * 2) {
                add({
                    category: 'torque_spike',
                    severity: peak > limNm ? 'critical' : 'warning',
                    atS: round(timeAt(peakIdx), 4),
                    frameIndex: peakIdx,
                    robotId,
                    joint: j,
                    metric: 'joint_torque_nm',
                    measured: round(peak, 2),
                    threshold: round(limNm, 2),
                    unit: 'Nm',
                    summary: `Joint ${j} torque spiked to ${round(peak, 2)} Nm (limit ${round(limNm, 2)} Nm) at t=${round(timeAt(peakIdx), 2)}s`,
                    rootCause: `External obstruction, collision load, or aggressive acceleration overloaded joint ${j}.`,
                });
            }
        }
    }

    // 4. Grasp slip / dropped payload / missed grasp
    const heldCol = col(`robot.${robotId}.held`);
    const czCol = col(`body.${payloadBody}.z`);
    const vzCol = col(`body.${payloadBody}.vz`);
    const cxCol = col(`body.${payloadBody}.x`), cyCol = col(`body.${payloadBody}.y`);
    const txCol = col(`robot.${robotId}.tool.x`), tyCol = col(`robot.${robotId}.tool.y`);
    if (heldCol >= 0) {
        const pickIdx = frames.findIndex(f => f[heldCol] >= 0);
        const gripCloses = commands.filter(c => c.verb === 'grip' && c.close === true);
        const gripOpens = commands.filter(c => c.verb === 'grip' && c.close === false);

        if (pickIdx < 0 && gripCloses.length > 0) {
            const closeT = finite(gripCloses[0].at) ? gripCloses[0].at : timeAt(Math.floor(frames.length / 2));
            let fIdx = frames.findIndex((_, i) => timeAt(i) >= closeT);
            if (fIdx < 0) fIdx = frames.length - 1;
            const offsetMm = txCol >= 0 && tyCol >= 0 && cxCol >= 0 && cyCol >= 0
                ? round(Math.hypot(frames[fIdx][txCol] - frames[fIdx][cxCol], frames[fIdx][tyCol] - frames[fIdx][cyCol]) * 1000, 1)
                : null;
            add({
                category: 'grasp_slip',
                severity: 'error',
                atS: round(timeAt(fIdx), 4),
                frameIndex: fIdx,
                robotId,
                body: payloadBody,
                metric: 'grasp_miss_offset_mm',
                measured: offsetMm ?? 0,
                threshold: cfg.graspMissOffsetMm,
                unit: 'mm',
                summary: `Gripper closed at t=${round(timeAt(fIdx), 2)}s without securing ${payloadBody}${offsetMm !== null ? ` (offset ${offsetMm} mm)` : ''}`,
                rootCause: 'End-effector pose missed grasp envelope when jaws closed.',
            });
        } else if (pickIdx >= 0) {
            const releaseIdx = frames.findIndex((f, i) => i > pickIdx && f[heldCol] < 0);
            if (releaseIdx > 0) {
                const releaseT = timeAt(releaseIdx);
                const intentionalOpen = gripOpens.some(g => finite(g.at) && Math.abs(g.at - releaseT) < 0.35);
                const startZ = czCol >= 0 ? frames[0][czCol] : null;
                const relZ = czCol >= 0 ? frames[releaseIdx][czCol] : null;
                if (!intentionalOpen && gripOpens.length > 0) {
                    add({
                        category: 'grasp_slip',
                        severity: 'critical',
                        atS: round(releaseT, 4),
                        frameIndex: releaseIdx,
                        robotId,
                        body: payloadBody,
                        metric: 'unexpected_release_height_mm',
                        measured: startZ !== null && relZ !== null ? round((relZ - startZ) * 1000, 1) : 0,
                        threshold: 0,
                        unit: 'mm',
                        summary: `Payload ${payloadBody} slipped out of gripper unexpectedly at t=${round(releaseT, 2)}s`,
                        rootCause: 'Payload lost contact with jaws prior to commanded release (insufficient grip force or high carry acceleration).',
                    });
                }
                if (vzCol >= 0) {
                    let peakImpact = 0, peakIdx = -1;
                    for (let i = releaseIdx + 1; i < frames.length; i++) {
                        const dt = timeAt(i) - timeAt(i - 1);
                        if (dt > 1e-6) {
                            const imp = Math.abs(frames[i][vzCol] - frames[i - 1][vzCol]) / dt * cubeMassKg;
                            if (imp > peakImpact) { peakImpact = imp; peakIdx = i; }
                        }
                    }
                    if (peakImpact > cfg.dropImpactN) {
                        add({
                            category: 'grasp_slip',
                            severity: peakImpact > cfg.dropImpactN * 3 ? 'error' : 'warning',
                            atS: round(timeAt(peakIdx), 4),
                            frameIndex: peakIdx,
                            robotId,
                            body: payloadBody,
                            metric: 'drop_impact_n',
                            measured: round(peakImpact, 3),
                            threshold: cfg.dropImpactN,
                            unit: 'N',
                            summary: `Payload ${payloadBody} dropped hard (${round(peakImpact, 2)} N impact) at t=${round(timeAt(peakIdx), 2)}s`,
                            rootCause: 'Gripper released too high above the target surface or before arm settled.',
                        });
                    }
                }
            }
        }
    }
}

function diagnoseChannelRecords({ records, robotId, cfg, jointLimits, torqueLimits, add }) {
    const timeOf = (r, i) => {
        if (finite(r.at)) return r.at;
        if (finite(r.t)) return r.t;
        if (typeof r.t === 'string') {
            const ms = Date.parse(r.t);
            if (Number.isFinite(ms)) return ms / 1000;
        }
        return i / 50;
    };
    const t0 = timeOf(records[0], 0);
    const relT = (r, i) => round(timeOf(r, i) - t0, 4);

    let lastGoal = null;
    let stallStart = null, stallJoint = null, stallErr = 0;
    let prevState = null, prevT = null;
    const torqueHistory = new Map();

    for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (!r || typeof r !== 'object') continue;
        const t = relT(r, i);

        // Explicit collision / fault events from hardware drivers (Franka FCI, UR RTDE, Centaur, xArm, ROS 2)
        if (r.event === 'collision' || r.collision === true || r.status === 'collision' || r.status === 'emergency_stop') {
            add({
                category: 'collision',
                severity: 'critical',
                atS: t,
                frameIndex: i,
                robotId,
                body: r.body ?? r.link ?? 'robot',
                metric: 'driver_safety_event',
                measured: 1,
                threshold: 0,
                unit: 'event',
                summary: `Hardware ${r.status ?? r.event} triggered at t=${round(t, 2)}s${r.reason ? `: ${r.reason}` : ''}`,
                rootCause: r.reason ?? 'Hardware controller reported collision or emergency stop reflex.',
            });
        }

        if (r.kind === 'command' && (r.verb === 'goal' || r.verb === 'targets')) {
            lastGoal = r.angles ?? r.joints ?? r.targets ?? null;
        }

        if (r.kind === 'state' || r.angles || r.torques || r.currents) {
            const angles = r.angles ?? r.joints ?? r.values?.angles ?? null;
            const torques = r.torques ?? r.effort ?? r.values?.torques ?? null;
            const currents = r.currents ?? r.values?.currents ?? null;

            // Torque spikes & limit breaches
            if (torques && typeof torques === 'object') {
                for (const [j, val] of Object.entries(torques)) {
                    if (!finite(val)) continue;
                    const mag = Math.abs(val);
                    const hist = torqueHistory.get(j) ?? [];
                    const lim = finite(torqueLimits[j]) ? torqueLimits[j] : cfg.maxTorqueNm;
                    const baseMed = hist.length >= 4 ? Math.max(1, median(hist)) : null;
                    if (mag > lim || (baseMed !== null && mag > baseMed * cfg.torqueSpikeRatio && mag > lim * 0.5)) {
                        add({
                            category: 'torque_spike',
                            severity: mag > lim ? 'critical' : 'warning',
                            atS: t,
                            frameIndex: i,
                            robotId,
                            joint: j,
                            metric: 'joint_torque_nm',
                            measured: round(mag, 2),
                            threshold: round(lim, 2),
                            unit: 'Nm',
                            summary: `Joint ${j} torque spike ${round(mag, 2)} Nm (limit ${round(lim, 2)} Nm) at t=${round(t, 2)}s`,
                            rootCause: `Actuator torque anomaly on ${j} indicating impact, pinch, or payload overload.`,
                        });
                    }
                    hist.push(mag);
                    torqueHistory.set(j, hist);
                }
            }

            // Motor current spikes
            if (currents && typeof currents === 'object') {
                for (const [j, val] of Object.entries(currents)) {
                    if (!finite(val)) continue;
                    const mag = Math.abs(val);
                    if (mag > cfg.maxCurrentA) {
                        add({
                            category: 'torque_spike',
                            severity: mag > cfg.maxCurrentA * 1.3 ? 'critical' : 'error',
                            atS: t,
                            frameIndex: i,
                            robotId,
                            joint: j,
                            metric: 'motor_current_a',
                            measured: round(mag, 2),
                            threshold: cfg.maxCurrentA,
                            unit: 'A',
                            summary: `Joint ${j} motor current reached ${round(mag, 2)} A (limit ${cfg.maxCurrentA} A) at t=${round(t, 2)}s`,
                            rootCause: `Excessive motor current draw on ${j} (mechanical stall or over-torque load).`,
                        });
                    }
                }
            }

            // Joint limits & motion stall detection
            if (angles && typeof angles === 'object') {
                for (const [j, q] of Object.entries(angles)) {
                    if (!finite(q)) continue;
                    const lim = jointLimits[j];
                    if (lim && ((finite(lim.max) && q > lim.max) || (finite(lim.min) && q < lim.min))) {
                        const bound = finite(lim.max) && q > lim.max ? lim.max : lim.min;
                        add({
                            category: 'joint_violation',
                            severity: 'error',
                            atS: t,
                            frameIndex: i,
                            robotId,
                            joint: j,
                            metric: 'joint_position_rad',
                            measured: round(q, 4),
                            threshold: round(bound, 4),
                            unit: 'rad',
                            summary: `Joint ${j} crossed position bound (${round(q, 3)} vs ${round(bound, 3)} rad) at t=${round(t, 2)}s`,
                            rootCause: `Real robot joint ${j} reported position outside declared soft limits.`,
                        });
                    }
                }

                // Stall detection: commanded goal differs significantly while velocity stays near zero
                if (lastGoal && prevState && prevT !== null && t > prevT) {
                    const dt = t - prevT;
                    let stalledNow = null;
                    for (const [j, target] of Object.entries(lastGoal)) {
                        const cur = angles[j], prev = prevState[j];
                        if (!finite(target) || !finite(cur) || !finite(prev)) continue;
                        const err = Math.abs(target - cur);
                        const vel = Math.abs(cur - prev) / dt;
                        if (err > cfg.stallCmdErrorRad && vel < cfg.stallVelEpsRadS) {
                            stalledNow = { j, err };
                            break;
                        }
                    }
                    if (stalledNow) {
                        if (stallStart === null) {
                            stallStart = t;
                            stallJoint = stalledNow.j;
                            stallErr = stalledNow.err;
                        } else if (t - stallStart >= cfg.stallMinDurationS) {
                            add({
                                category: 'collision',
                                severity: 'error',
                                atS: stallStart,
                                frameIndex: i,
                                robotId,
                                joint: stallJoint,
                                metric: 'stall_tracking_error_rad',
                                measured: round(stallErr, 3),
                                threshold: cfg.stallCmdErrorRad,
                                unit: 'rad',
                                summary: `Joint ${stallJoint} stalled for ${round(t - stallStart, 2)}s (${round(stallErr, 3)} rad from goal) starting at t=${round(stallStart, 2)}s`,
                                rootCause: `Actuator ${stallJoint} failed to advance toward its commanded target (blocked by obstacle or torque limit).`,
                            });
                            stallStart = null;
                        }
                    } else {
                        stallStart = null;
                    }
                }
                prevState = angles;
                prevT = t;
            }

            // Explicit slip telemetry (`slip: true` or gripper force drop while carrying)
            if (r.slip === true || r.event === 'grasp_slip') {
                add({
                    category: 'grasp_slip',
                    severity: 'error',
                    atS: t,
                    frameIndex: i,
                    robotId,
                    body: r.object ?? 'payload',
                    metric: 'gripper_slip',
                    measured: 1,
                    threshold: 0,
                    unit: 'event',
                    summary: `Gripper slip detected at t=${round(t, 2)}s`,
                    rootCause: r.reason ?? 'Tactile/jaw-width sensor reported payload slip during grasp.',
                });
            }
        }
    }
}

function diagnoseTwinDivergence({ twinCompare, robotId, cfg, add }) {
    if (twinCompare.maxSpatialMm > cfg.twinSpatialDivergenceMm) {
        add({
            category: 'twin_divergence',
            severity: twinCompare.maxSpatialMm > cfg.twinSpatialDivergenceMm * 2 ? 'critical' : 'error',
            atS: twinCompare.peakSpatialAt ?? 0,
            robotId,
            metric: 'twin_spatial_error_mm',
            measured: round(twinCompare.maxSpatialMm, 2),
            threshold: cfg.twinSpatialDivergenceMm,
            unit: 'mm',
            summary: `Real robot diverged ${round(twinCompare.maxSpatialMm, 2)} mm from digital twin at t=${round(twinCompare.peakSpatialAt ?? 0, 2)}s (p95 ${round(twinCompare.p95SpatialMm, 2)} mm)`,
            rootCause: 'Sim-to-real kinematic offset, calibration drift, or unmodeled payload deflection exceeded spatial tolerance.',
        });
    }
    if (twinCompare.maxJointRad > cfg.twinJointDivergenceRad) {
        add({
            category: 'twin_divergence',
            severity: twinCompare.maxJointRad > cfg.twinJointDivergenceRad * 2 ? 'error' : 'warning',
            atS: twinCompare.peakJointAt ?? 0,
            robotId,
            joint: twinCompare.worstJoint ?? undefined,
            metric: 'twin_joint_error_rad',
            measured: round(twinCompare.maxJointRad, 4),
            threshold: cfg.twinJointDivergenceRad,
            unit: 'rad',
            summary: `Joint ${twinCompare.worstJoint ?? 'chain'} diverged ${round(twinCompare.maxJointRad, 3)} rad from twin at t=${round(twinCompare.peakJointAt ?? 0, 2)}s`,
            rootCause: `Joint zero offset, servo compliance, or tracking lag on ${twinCompare.worstJoint ?? 'arm'} between twin and physical unit.`,
        });
    }
}

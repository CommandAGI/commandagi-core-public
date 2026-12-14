/**
 * Geometry-Aware Physical Seating Verification (`factory-seating.js`).
 *
 * Pure ES module — zero DOM, zero Node builtins, zero external dependencies.
 *
 * Runs ALONGSIDE legacy `partIn` in `factory-station.js` (never modifying legacy
 * scoring). Explicitly separates five distinct factory verification states:
 *   1. `commanded`            — a controller/PLC issued a place/clamp/start command
 *   2. `observed`             — a sensor/camera observed the part in view
 *   3. `physically_supported` — geometry, orientation, upward support contact,
 *                               continuous dwell, and absence of lingering grasp hold
 *   4. `process_complete`     — machine cycle ran to completion without refusal
 *   5. `inspected`            — post-process metrology/gauge check passed
 *
 * When evidence is absent (occluded single camera in `video_only` mode, or a
 * missing contact/gripper telemetry channel), refuses to assert `seated` and
 * returns `verdict: 'unverified'`, `outcome: 'unknown'`.
 */

export const SEATING_STATES = Object.freeze([
    'commanded',
    'observed',
    'physically_supported',
    'process_complete',
    'inspected',
]);

export const SEATING_VERDICTS = Object.freeze(['seated', 'not_seated', 'unverified']);
export const SEATING_OUTCOMES = Object.freeze(['seated', 'failed', 'unknown']);

export const DEFAULT_SEATING_TOLERANCES = Object.freeze({
    xyMaxOffset_m: 0.015,
    zMaxError_m: 0.008,
    maxTilt_deg: 6.0,
    minSupportForceN: 1.0,
    minUpwardNormalZ: 0.75,
    maxLinearSpeed_mps: 0.05,
    minClearanceM: 0.008,
});

const round = (v, k = 1e6) => (Number.isFinite(v) ? Math.round(v * k) / k : null);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function normalizeQuat(q) {
    if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) {
        return [0, 0, 0, 1];
    }
    const n = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!(n > 1e-12)) return [0, 0, 0, 1];
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function quatConj([x, y, z, w]) {
    return [-x, -y, -z, w];
}

function quatMul(a, b) {
    const [ax, ay, az, aw] = a;
    const [bx, by, bz, bw] = b;
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ];
}

function rotateVec(q, v) {
    const [qx, qy, qz, qw] = q;
    const [vx, vy, vz] = v;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

function unitVec3(v, fallback = [0, 0, 1]) {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) return [...fallback];
    const n = Math.hypot(v[0], v[1], v[2]);
    if (!(n > 1e-12)) return [...fallback];
    return [v[0] / n, v[1] / n, v[2] / n];
}

/**
 * Legacy AABB center-in-region predicate mirroring `factory-station.js` `partIn`.
 * Provided solely as a read-only baseline comparator to expose false positives
 * (hovering, tilted on rim, lingering grasp, transient crossing).
 */
export function legacyPartIn(partPosition, region) {
    if (!Array.isArray(partPosition) || partPosition.length < 3 || !partPosition.every(Number.isFinite)) {
        return false;
    }
    if (!region || !Array.isArray(region.centre_m) || !Array.isArray(region.half_m)) {
        return false;
    }
    return region.centre_m.every(
        (c, i) => i >= region.half_m.length || Math.abs(partPosition[i] - c) <= region.half_m[i] + 1e-9,
    );
}

/**
 * Transform a part pose into the fixture's local coordinate frame and compute
 * lateral offset, Z datum error, and tilt angle (deg).
 */
export function computeFixtureRelativePose(partPose, fixturePose, fixturePocketSpec = {}) {
    const fp = Array.isArray(fixturePose?.p) && fixturePose.p.length === 3 ? fixturePose.p : [0, 0, 0];
    const fq = normalizeQuat(fixturePose?.q);
    const fqInv = quatConj(fq);

    const pp = Array.isArray(partPose?.p) && partPose.p.length === 3 ? partPose.p : null;
    if (!pp || !pp.every(Number.isFinite)) {
        return null;
    }
    const pq = normalizeQuat(partPose?.q);

    const relWorld = [pp[0] - fp[0], pp[1] - fp[1], pp[2] - fp[2]];
    const localPos = rotateVec(fqInv, relWorld);

    // Relative orientation of part in fixture local frame
    const relQ = normalizeQuat(quatMul(fqInv, pq));
    const expectedUp = unitVec3(fixturePocketSpec.expectedUpAxis, [0, 0, 1]);
    const partUpInFixture = rotateVec(relQ, [0, 0, 1]);
    const cosTilt = clamp(
        partUpInFixture[0] * expectedUp[0] +
        partUpInFixture[1] * expectedUp[1] +
        partUpInFixture[2] * expectedUp[2],
        -1,
        1,
    );
    const tiltDeg = (Math.acos(cosTilt) * 180) / Math.PI;

    // Expected seated part center in fixture local frame
    const partHalfZ = Number.isFinite(partPose?.halfExtents?.[2])
        ? partPose.halfExtents[2]
        : Number.isFinite(fixturePocketSpec.partHalfExtents_m?.[2])
            ? fixturePocketSpec.partHalfExtents_m[2]
            : 0.04;

    const targetLocal = Array.isArray(fixturePocketSpec.targetLocal_m) && fixturePocketSpec.targetLocal_m.length === 3
        ? fixturePocketSpec.targetLocal_m
        : [
            Number(fixturePocketSpec.pocketCenterLocal_m?.[0] ?? 0),
            Number(fixturePocketSpec.pocketCenterLocal_m?.[1] ?? 0),
            Number(fixturePocketSpec.datumZ_m ?? fixturePocketSpec.floorOffsetZ_m ?? 0) + partHalfZ,
        ];

    const dx = localPos[0] - targetLocal[0];
    const dy = localPos[1] - targetLocal[1];
    const dz = localPos[2] - targetLocal[2];

    const v = Array.isArray(partPose?.v) && partPose.v.length === 3 && partPose.v.every(Number.isFinite)
        ? partPose.v
        : [0, 0, 0];
    const speedMps = Math.hypot(v[0], v[1], v[2]);

    return {
        localPos_m: localPos.map(x => round(x)),
        targetLocal_m: targetLocal.map(x => round(x)),
        localOffset_m: [round(dx), round(dy), round(dz)],
        absDx_m: Math.abs(dx),
        absDy_m: Math.abs(dy),
        xyOffset_m: Math.hypot(dx, dy),
        zError_m: Math.abs(dz),
        signedZError_m: dz,
        tilt_deg: tiltDeg,
        speed_mps: speedMps,
    };
}

/**
 * Sum upward support normal force (N) from contact records in the fixture frame.
 */
export function evaluateSupportContacts(contacts, fixturePose, fixturePocketSpec = {}, minUpwardNormalZ = 0.75) {
    if (contacts === null || contacts === undefined) {
        return { available: false, upwardSupportForceN: null, totalForceN: null, supportingContacts: 0, totalContacts: 0 };
    }
    if (!Array.isArray(contacts)) {
        return { available: false, upwardSupportForceN: null, totalForceN: null, supportingContacts: 0, totalContacts: 0 };
    }

    const fqInv = quatConj(normalizeQuat(fixturePose?.q));
    const expectedUp = unitVec3(fixturePocketSpec.expectedUpAxis, [0, 0, 1]);
    const allowedBodies = Array.isArray(fixturePocketSpec.supportBodyIds) && fixturePocketSpec.supportBodyIds.length > 0
        ? new Set(fixturePocketSpec.supportBodyIds)
        : null;

    let upwardForceN = 0;
    let totalForceN = 0;
    let supportingContacts = 0;

    for (const c of contacts) {
        if (!c || typeof c !== 'object') continue;
        const otherId = c.other ?? c.supportBody ?? c.body ?? null;
        if (allowedBodies && otherId !== null && !allowedBodies.has(otherId)) {
            continue;
        }
        let fn = Number.isFinite(c.normalForceN)
            ? c.normalForceN
            : Number.isFinite(c.forceN)
                ? c.forceN
                : Number.isFinite(c.n)
                    ? c.n
                    : Number.isFinite(c.impulseNs) && Number.isFinite(c.dt) && c.dt > 0
                        ? c.impulseNs / c.dt
                        : 0;
        if (!(fn > 0)) continue;
        totalForceN += fn;

        let align = 1.0;
        if (Array.isArray(c.normal) && c.normal.length === 3 && c.normal.every(Number.isFinite)) {
            const worldN = unitVec3(c.normal, [0, 0, 1]);
            const localN = rotateVec(fqInv, worldN);
            align = localN[0] * expectedUp[0] + localN[1] * expectedUp[1] + localN[2] * expectedUp[2];
        } else if (c.upward === false) {
            align = 0;
        }

        if (align >= minUpwardNormalZ) {
            upwardForceN += fn * align;
            supportingContacts += 1;
        }
    }

    return {
        available: true,
        upwardSupportForceN: upwardForceN,
        totalForceN,
        supportingContacts,
        totalContacts: contacts.length,
    };
}

function resolveTolerances(fixturePocketSpec = {}, tolerances = {}) {
    const derived = {};
    const configured = {};

    // XY clearance: prefer explicit pocketHalfXY_m minus part half-extents if available, or explicit pocket clearance
    let xyMax = DEFAULT_SEATING_TOLERANCES.xyMaxOffset_m;
    let xySource = 'configured_default';
    let xyHalfX = null;
    let xyHalfY = null;

    if (Number.isFinite(tolerances.xyMaxOffset_m)) {
        xyMax = tolerances.xyMaxOffset_m;
        xySource = 'configured';
    } else if (Array.isArray(fixturePocketSpec.pocketHalfXY_m) && fixturePocketSpec.pocketHalfXY_m.length === 2) {
        xyHalfX = fixturePocketSpec.pocketHalfXY_m[0];
        xyHalfY = fixturePocketSpec.pocketHalfXY_m[1];
        xyMax = Math.max(xyHalfX, xyHalfY);
        xySource = 'derived_from_fixture_pocket';
    }

    let minSupportForceN = DEFAULT_SEATING_TOLERANCES.minSupportForceN;
    let forceSource = 'configured_default';
    if (Number.isFinite(tolerances.minSupportForceN)) {
        minSupportForceN = tolerances.minSupportForceN;
        forceSource = 'configured';
    } else if (Number.isFinite(fixturePocketSpec.partMassKg) && fixturePocketSpec.partMassKg > 0) {
        minSupportForceN = round(0.35 * fixturePocketSpec.partMassKg * 9.80665, 1000);
        forceSource = 'derived_from_part_weight';
    }

    const resolved = {
        xyMaxOffset_m: xyMax,
        xyHalfX_m: xyHalfX,
        xyHalfY_m: xyHalfY,
        zMaxError_m: Number.isFinite(tolerances.zMaxError_m) ? tolerances.zMaxError_m : DEFAULT_SEATING_TOLERANCES.zMaxError_m,
        maxTilt_deg: Number.isFinite(tolerances.maxTilt_deg) ? tolerances.maxTilt_deg : DEFAULT_SEATING_TOLERANCES.maxTilt_deg,
        minSupportForceN,
        minUpwardNormalZ: Number.isFinite(tolerances.minUpwardNormalZ) ? tolerances.minUpwardNormalZ : DEFAULT_SEATING_TOLERANCES.minUpwardNormalZ,
        maxLinearSpeed_mps: Number.isFinite(tolerances.maxLinearSpeed_mps) ? tolerances.maxLinearSpeed_mps : DEFAULT_SEATING_TOLERANCES.maxLinearSpeed_mps,
        minClearanceM: Number.isFinite(tolerances.minClearanceM) ? tolerances.minClearanceM : DEFAULT_SEATING_TOLERANCES.minClearanceM,
    };

    const provenance = {
        xyMaxOffset_m: xySource,
        zMaxError_m: Number.isFinite(tolerances.zMaxError_m) ? 'configured' : 'configured_default',
        maxTilt_deg: Number.isFinite(tolerances.maxTilt_deg) ? 'configured' : 'configured_default',
        minSupportForceN: forceSource,
        minUpwardNormalZ: Number.isFinite(tolerances.minUpwardNormalZ) ? 'configured' : 'configured_default',
        maxLinearSpeed_mps: Number.isFinite(tolerances.maxLinearSpeed_mps) ? 'configured' : 'configured_default',
        minClearanceM: Number.isFinite(tolerances.minClearanceM) ? 'configured' : 'configured_default',
    };

    void derived;
    void configured;
    return { resolved, provenance };
}

function evaluateInstantaneousSample({ partPose, fixturePose, fixturePocketSpec, contacts, gripperState, tol }) {
    const rel = computeFixtureRelativePose(partPose, fixturePose, fixturePocketSpec);
    if (!rel) {
        return { valid: false, missing: true, reasons: ['missing_pose'] };
    }

    const sup = evaluateSupportContacts(contacts, fixturePose, fixturePocketSpec, tol.minUpwardNormalZ);
    const hasGripper = gripperState !== null && gripperState !== undefined && typeof gripperState === 'object';

    const poseXY = tol.xyHalfX_m !== null && tol.xyHalfY_m !== null
        ? (rel.absDx_m <= tol.xyHalfX_m + 1e-9 && rel.absDy_m <= tol.xyHalfY_m + 1e-9)
        : (rel.xyOffset_m <= tol.xyMaxOffset_m + 1e-9);
    const poseZ = rel.zError_m <= tol.zMaxError_m + 1e-9;
    const tilt = rel.tilt_deg <= tol.maxTilt_deg + 1e-9;
    const stabilitySpeed = rel.speed_mps <= tol.maxLinearSpeed_mps + 1e-9;

    const supportForce = sup.available ? sup.upwardSupportForceN >= tol.minSupportForceN - 1e-9 : null;

    let noLingeringGrasp = null;
    let gripperHolding = null;
    let gripperClearanceM = null;
    if (hasGripper) {
        gripperHolding = Boolean(gripperState.holding);
        gripperClearanceM = Number.isFinite(gripperState.clearanceM) ? gripperState.clearanceM : null;
        const clearanceOk = gripperClearanceM === null ? !gripperHolding : gripperClearanceM >= tol.minClearanceM - 1e-9;
        noLingeringGrasp = !gripperHolding && clearanceOk;
    }

    const reasons = [];
    if (!sup.available || !hasGripper) {
        reasons.push('missing_telemetry');
    }
    if (noLingeringGrasp === false) reasons.push('lingering_grasp');
    if (!poseXY) reasons.push('pose_xy_out_of_pocket');
    if (!poseZ) reasons.push('pose_z_not_on_datum');
    if (!tilt) reasons.push('excessive_tilt');
    if (supportForce === false) reasons.push('no_support_contact');
    if (!stabilitySpeed) reasons.push('excessive_velocity');

    const instantaneousSupported =
        poseXY &&
        poseZ &&
        tilt &&
        stabilitySpeed &&
        supportForce === true &&
        noLingeringGrasp === true;

    return {
        valid: true,
        missing: !sup.available || !hasGripper,
        instantaneousSupported,
        rel,
        sup,
        gripperHolding,
        gripperClearanceM,
        checks: {
            poseXY,
            poseZ,
            tilt,
            supportForce,
            stabilitySpeed,
            noLingeringGrasp,
        },
        reasons,
    };
}

/**
 * Compute continuous dwell duration (s) over a chronological history array.
 * Requires every sample in the contiguous supporting run to satisfy all
 * instantaneous seating criteria (pose, orientation, support contact, no grasp).
 */
function computeContinuousDwell(history, defaultFixturePose, fixturePocketSpec, defaultContacts, defaultGripperState, tol) {
    if (!Array.isArray(history) || history.length === 0) {
        return { trailingDwellS: 0, maxContinuousDwellS: 0, sampleCount: 0, supportedSamples: 0 };
    }
    const sorted = [...history]
        .filter(s => s && Number.isFinite(s.t))
        .sort((a, b) => a.t - b.t);
    if (sorted.length === 0) {
        return { trailingDwellS: 0, maxContinuousDwellS: 0, sampleCount: 0, supportedSamples: 0 };
    }

    let maxDwell = 0;
    let runStart = null;
    let lastSupportedT = null;
    let supportedSamples = 0;

    for (const s of sorted) {
        const res = evaluateInstantaneousSample({
            partPose: s.partPose,
            fixturePose: s.fixturePose ?? defaultFixturePose,
            fixturePocketSpec,
            contacts: s.contacts !== undefined ? s.contacts : defaultContacts,
            gripperState: s.gripperState !== undefined ? s.gripperState : defaultGripperState,
            tol,
        });
        if (res.instantaneousSupported) {
            supportedSamples += 1;
            if (runStart === null) runStart = s.t;
            lastSupportedT = s.t;
            const dur = lastSupportedT - runStart;
            if (dur > maxDwell) maxDwell = dur;
        } else {
            runStart = null;
            lastSupportedT = null;
        }
    }

    const trailingDwellS = runStart !== null && lastSupportedT !== null ? lastSupportedT - runStart : 0;
    return {
        trailingDwellS,
        maxContinuousDwellS: maxDwell,
        sampleCount: sorted.length,
        supportedSamples,
    };
}

/**
 * Verify physical seating of a part on a fixture with strict separation of
 * commanded, observed, physically_supported, process_complete, and inspected states.
 */
export function verifyPhysicalSeating({
    partPose = null,
    fixturePose = { p: [0, 0, 0], q: [0, 0, 0, 1] },
    fixturePocketSpec = {},
    contacts = undefined,
    gripperState = undefined,
    history = null,
    dwellS = 0.25,
    tolerances = {},
    evidenceMode = 'full_telemetry',
    cameraVisibility = null,
    commanded = true,
    processComplete = null,
    inspected = null,
} = {}) {
    const requiredDwellS = Number.isFinite(dwellS) && dwellS >= 0 ? dwellS : 0.25;
    const { resolved: tol, provenance: toleranceProvenance } = resolveTolerances(fixturePocketSpec, tolerances);

    // Determine legacy `partIn` verdict for side-by-side false-positive comparison
    const legacyRegion = fixturePocketSpec.region ?? (
        Array.isArray(fixturePose?.p) && fixturePose.p.length === 3
            ? {
                centre_m: [
                    fixturePose.p[0] + (fixturePocketSpec.pocketCenterLocal_m?.[0] ?? 0),
                    fixturePose.p[1] + (fixturePocketSpec.pocketCenterLocal_m?.[1] ?? 0),
                    fixturePose.p[2] + (fixturePocketSpec.datumZ_m ?? fixturePocketSpec.floorOffsetZ_m ?? 0) + (fixturePocketSpec.partHalfExtents_m?.[2] ?? 0.04),
                ],
                half_m: [
                    fixturePocketSpec.pocketHalfXY_m?.[0] ?? 0.03,
                    fixturePocketSpec.pocketHalfXY_m?.[1] ?? 0.03,
                    0.05,
                ],
            }
            : null
    );
    const legacyPartInWouldClaim = legacyPartIn(partPose?.p, legacyRegion);

    const occluded = Boolean(cameraVisibility?.occluded);
    const visibleViews = Array.isArray(cameraVisibility?.visibleViews) ? cameraVisibility.visibleViews : [];

    // 1. Video-only mode with occlusion: explicitly refuse to claim seated!
    if (evidenceMode === 'video_only' && occluded) {
        const states = {
            commanded: commanded ? 'confirmed' : 'denied',
            observed: 'unverified',
            physically_supported: 'unverified',
            process_complete: processComplete === null ? 'unverified' : (processComplete ? 'confirmed' : 'denied'),
            inspected: inspected === null ? 'unverified' : (inspected ? 'confirmed' : 'denied'),
        };
        return {
            verdict: 'unverified',
            outcome: 'unknown',
            seated: false,
            reason: 'occluded',
            reasons: ['occluded'],
            evidenceMode,
            states,
            checks: {
                poseXY: null,
                poseZ: null,
                tilt: null,
                supportForce: null,
                stabilitySpeed: null,
                noLingeringGrasp: null,
                dwell: null,
                visibility: false,
            },
            observables: {
                occluded: true,
                visibleViews,
                cameraId: cameraVisibility?.cameraId ?? null,
                requiredDwell_s: requiredDwellS,
            },
            tolerances: tol,
            toleranceProvenance,
            legacyPartInWouldClaim,
            falsePositiveAgainstLegacy: legacyPartInWouldClaim,
            captionProposal: 'The gripper released the blank toward the fixture; final seating is occluded and unverified.',
        };
    }

    // 2. Evaluate instantaneous geometry, contact support, and gripper release
    const inst = evaluateInstantaneousSample({
        partPose,
        fixturePose,
        fixturePocketSpec,
        contacts,
        gripperState,
        tol,
    });

    if (!inst.valid) {
        const states = {
            commanded: commanded ? 'confirmed' : 'denied',
            observed: 'unverified',
            physically_supported: 'unverified',
            process_complete: processComplete === null ? 'unverified' : (processComplete ? 'confirmed' : 'denied'),
            inspected: inspected === null ? 'unverified' : (inspected ? 'confirmed' : 'denied'),
        };
        return {
            verdict: 'unverified',
            outcome: 'unknown',
            seated: false,
            reason: 'missing_telemetry',
            reasons: ['missing_pose', 'missing_telemetry'],
            evidenceMode,
            states,
            checks: {
                poseXY: null,
                poseZ: null,
                tilt: null,
                supportForce: null,
                stabilitySpeed: null,
                noLingeringGrasp: null,
                dwell: null,
                visibility: !occluded,
            },
            observables: { occluded, visibleViews, requiredDwell_s: requiredDwellS },
            tolerances: tol,
            toleranceProvenance,
            legacyPartInWouldClaim,
            falsePositiveAgainstLegacy: legacyPartInWouldClaim,
            captionProposal: 'Part pose telemetry is unavailable; seating remains unverified.',
        };
    }

    // 3. Evaluate continuous persistence (dwell)
    const dwellInfo = Array.isArray(history) && history.length > 0
        ? computeContinuousDwell(history, fixturePose, fixturePocketSpec, contacts, gripperState, tol)
        : null;

    const effectiveDwellS = dwellInfo
        ? dwellInfo.trailingDwellS
        : (requiredDwellS === 0 && inst.instantaneousSupported ? 0 : 0);
    const dwellPassed = requiredDwellS === 0
        ? inst.instantaneousSupported
        : (dwellInfo !== null && effectiveDwellS >= requiredDwellS - 1e-9);

    // 4. Video-only mode without occlusion still lacks contact force telemetry unless provided
    if (evidenceMode === 'video_only' && !inst.sup.available) {
        const states = {
            commanded: commanded ? 'confirmed' : 'denied',
            observed: 'confirmed',
            physically_supported: 'unverified',
            process_complete: processComplete === null ? 'unverified' : (processComplete ? 'confirmed' : 'denied'),
            inspected: inspected === null ? 'unverified' : (inspected ? 'confirmed' : 'denied'),
        };
        return {
            verdict: 'unverified',
            outcome: 'unknown',
            seated: false,
            reason: 'missing_telemetry',
            reasons: ['missing_telemetry'],
            evidenceMode,
            states,
            checks: {
                ...inst.checks,
                dwell: null,
                visibility: true,
            },
            observables: {
                localOffset_m: inst.rel.localOffset_m,
                xyOffset_m: round(inst.rel.xyOffset_m),
                zError_m: round(inst.rel.zError_m),
                signedZError_m: round(inst.rel.signedZError_m),
                tilt_deg: round(inst.rel.tilt_deg, 1000),
                speed_mps: round(inst.rel.speed_mps, 10000),
                upwardSupportForce_n: null,
                supportingContacts: 0,
                gripperHolding: inst.gripperHolding,
                gripperClearance_m: inst.gripperClearanceM,
                continuousDwell_s: dwellInfo ? round(dwellInfo.trailingDwellS, 10000) : null,
                maxContinuousDwell_s: dwellInfo ? round(dwellInfo.maxContinuousDwellS, 10000) : null,
                requiredDwell_s: requiredDwellS,
                occluded: false,
                visibleViews,
            },
            tolerances: tol,
            toleranceProvenance,
            legacyPartInWouldClaim,
            falsePositiveAgainstLegacy: legacyPartInWouldClaim,
            captionProposal: 'The blank is visible near the fixture, but support-contact telemetry is absent; physical seating is unverified.',
        };
    }

    // 5. Missing telemetry channel in any mode
    if (inst.missing) {
        const hardFailures = inst.reasons.filter(r => r !== 'missing_telemetry');
        const verdict = hardFailures.length > 0 ? 'not_seated' : 'unverified';
        const outcome = hardFailures.length > 0 ? 'failed' : 'unknown';
        const reason = hardFailures.length > 0 ? hardFailures[0] : 'missing_telemetry';
        const states = {
            commanded: commanded ? 'confirmed' : 'denied',
            observed: occluded ? 'unverified' : 'confirmed',
            physically_supported: hardFailures.length > 0 ? 'denied' : 'unverified',
            process_complete: processComplete === null ? 'unverified' : (processComplete ? 'confirmed' : 'denied'),
            inspected: inspected === null ? 'unverified' : (inspected ? 'confirmed' : 'denied'),
        };
        return {
            verdict,
            outcome,
            seated: false,
            reason,
            reasons: inst.reasons,
            evidenceMode,
            states,
            checks: {
                ...inst.checks,
                dwell: dwellInfo ? dwellPassed : null,
                visibility: !occluded,
            },
            observables: {
                localOffset_m: inst.rel.localOffset_m,
                xyOffset_m: round(inst.rel.xyOffset_m),
                zError_m: round(inst.rel.zError_m),
                signedZError_m: round(inst.rel.signedZError_m),
                tilt_deg: round(inst.rel.tilt_deg, 1000),
                speed_mps: round(inst.rel.speed_mps, 10000),
                upwardSupportForce_n: inst.sup.available ? round(inst.sup.upwardSupportForceN, 1000) : null,
                supportingContacts: inst.sup.supportingContacts,
                gripperHolding: inst.gripperHolding,
                gripperClearance_m: inst.gripperClearanceM,
                continuousDwell_s: dwellInfo ? round(dwellInfo.trailingDwellS, 10000) : null,
                maxContinuousDwell_s: dwellInfo ? round(dwellInfo.maxContinuousDwellS, 10000) : null,
                requiredDwell_s: requiredDwellS,
                occluded,
                visibleViews,
            },
            tolerances: tol,
            toleranceProvenance,
            legacyPartInWouldClaim,
            falsePositiveAgainstLegacy: legacyPartInWouldClaim,
            captionProposal: hardFailures.length > 0
                ? `Seating check failed (${reason}) with partial telemetry.`
                : 'Required contact or gripper telemetry channel is missing; seating remains unverified.',
        };
    }

    // 6. Full physical evaluation
    const reasons = [...inst.reasons];
    if (inst.instantaneousSupported && !dwellPassed) {
        reasons.push('insufficient_dwell');
    } else if (!dwellPassed && !reasons.includes('insufficient_dwell')) {
        reasons.push('insufficient_dwell');
    }

    const seated = inst.instantaneousSupported && dwellPassed;
    const verdict = seated ? 'seated' : 'not_seated';
    const outcome = seated ? 'seated' : 'failed';
    const primaryReason = seated ? 'ok' : reasons[0];

    const states = {
        commanded: commanded ? 'confirmed' : 'denied',
        observed: occluded && visibleViews.length === 0 ? 'unverified' : 'confirmed',
        physically_supported: seated ? 'confirmed' : 'denied',
        process_complete: processComplete === null ? 'unverified' : (processComplete ? 'confirmed' : 'denied'),
        inspected: inspected === null ? 'unverified' : (inspected ? 'confirmed' : 'denied'),
    };

    const captionProposal = seated
        ? 'The blank seated on the fixture datum with stable upward support and cleared gripper.'
        : primaryReason === 'lingering_grasp'
            ? 'The blank is within the fixture region but the gripper has not released and cleared.'
            : primaryReason === 'insufficient_dwell'
                ? 'The blank crossed the fixture region transiently without meeting the continuous support dwell.'
                : `The gripper attempted placement, but physical seating failed (${primaryReason}).`;

    return {
        verdict,
        outcome,
        seated,
        reason: primaryReason,
        reasons: seated ? [] : reasons,
        evidenceMode,
        states,
        checks: {
            ...inst.checks,
            dwell: dwellPassed,
            visibility: !occluded || visibleViews.length > 0,
        },
        observables: {
            localOffset_m: inst.rel.localOffset_m,
            xyOffset_m: round(inst.rel.xyOffset_m),
            zError_m: round(inst.rel.zError_m),
            signedZError_m: round(inst.rel.signedZError_m),
            tilt_deg: round(inst.rel.tilt_deg, 1000),
            speed_mps: round(inst.rel.speed_mps, 10000),
            upwardSupportForce_n: round(inst.sup.upwardSupportForceN, 1000),
            totalContactForce_n: round(inst.sup.totalForceN, 1000),
            supportingContacts: inst.sup.supportingContacts,
            gripperHolding: inst.gripperHolding,
            gripperClearance_m: inst.gripperClearanceM,
            continuousDwell_s: round(effectiveDwellS, 10000),
            maxContinuousDwell_s: dwellInfo ? round(dwellInfo.maxContinuousDwellS, 10000) : 0,
            requiredDwell_s: requiredDwellS,
            occluded,
            visibleViews,
        },
        tolerances: tol,
        toleranceProvenance,
        legacyPartInWouldClaim,
        falsePositiveAgainstLegacy: legacyPartInWouldClaim && !seated,
        captionProposal,
    };
}

/**
 * Summarize all five lifecycle states for a complete machine-tending cycle.
 */
export function summarizeFiveStates({
    commanded = false,
    observed = 'unverified',
    seatingResult = null,
    machineSummary = null,
    inspectionResult = null,
} = {}) {
    const processComplete = machineSummary
        ? (machineSummary.cycles >= 1 && (machineSummary.processed?.length ?? 0) >= 1 && (machineSummary.refusals?.length ?? 0) === 0
            ? 'confirmed'
            : 'denied')
        : 'unverified';

    const inspected = inspectionResult !== null && inspectionResult !== undefined
        ? (inspectionResult === true || inspectionResult?.pass === true ? 'confirmed' : 'denied')
        : (machineSummary?.signals && 'pass' in machineSummary.signals && machineSummary.signals.pass !== null
            ? (machineSummary.signals.pass ? 'confirmed' : 'denied')
            : 'unverified');

    return {
        commanded: commanded ? 'confirmed' : 'denied',
        observed: typeof observed === 'boolean' ? (observed ? 'confirmed' : 'denied') : (seatingResult?.states?.observed ?? observed),
        physically_supported: seatingResult ? seatingResult.states.physically_supported : 'unverified',
        process_complete: processComplete,
        inspected,
    };
}

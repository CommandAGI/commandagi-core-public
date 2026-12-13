/**
 * Robot trajectory extraction, colorization, camera projection, and twin-vs-real comparison (pure).
 *
 * Bridges recorded simulation frames (`data.bin` fields/frames), channel telemetry records (`state` with
 * joint angles / end-effector poses), and planned command streams (`trajectory`, `ik`, `goal`) into:
 *   1. 3D end-effector & multi-joint trajectory ribbons colored by velocity or error severity for the 3D digital twin.
 *   2. 2D real-environment camera overlays projected through calibrated camera intrinsics/extrinsics (`cameraOf`).
 *   3. Synced twin-vs-real comparison metrics (spatial deviation in mm, per-joint radian deviation, peak timestamps).
 */
import { cameraOf } from './scene-render.js';

const finite = x => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round = (x, d = 6) => {
    const f = 10 ** d;
    return Math.round(x * f) / f;
};

/** Discover robot ids present in `fields` (`robot.<id>.tool.x` or `robot.<id>.<joint>.q`). */
export function discoverRobotsInFields(fields) {
    const ids = new Set();
    for (const f of fields ?? []) {
        const m = /^robot\.([^.]+)\./.exec(f);
        if (m) ids.add(m[1]);
    }
    return [...ids];
}

/** Discover joint names for `robotId` in `fields` (`robot.<id>.<joint>.q`). */
export function discoverJointsInFields(fields, robotId) {
    const out = [], prefix = `robot.${robotId}.`;
    for (const f of fields ?? []) {
        if (!f.startsWith(prefix) || !f.endsWith('.q')) continue;
        const joint = f.slice(prefix.length, -2);
        if (joint && !joint.includes('.')) out.push(joint);
    }
    return out;
}

/**
 * Extract 3D end-effector and multi-joint trajectories from recorded simulation frames (`fields`, `frames`),
 * channel state records (`states`), or planned commands (`commands`).
 *
 * → {
 *     robotId,
 *     joints: string[],
 *     samples: [{ t, frameIndex, pos: [x,y,z] | null, quat: [x,y,z,w] | null, joints: { [j]: rad },
 *                 speedMps, accelMps2, jointVel: { [j]: rad/s }, held?: number }],
 *     stats: { count, durationS, lengthM, maxSpeedMps, meanSpeedMps, bounds: { min, max } | null }
 *   }
 */
export function extractRobotTrajectories({ fields = null, frames = null, states = null, commands = null, robotId = null, joints = null } = {}) {
    if (Array.isArray(fields) && Array.isArray(frames) && frames.length) {
        return extractFromSimFrames({ fields, frames, robotId, joints });
    }
    if (Array.isArray(states) && states.length) {
        return extractFromStateRecords({ states, robotId: robotId ?? 'arm', joints });
    }
    if (Array.isArray(commands) && commands.length) {
        return extractFromCommands({ commands, robotId: robotId ?? 'arm', joints });
    }
    return {
        robotId: robotId ?? 'arm',
        joints: joints ? [...joints] : [],
        samples: [],
        stats: { count: 0, durationS: 0, lengthM: 0, maxSpeedMps: 0, meanSpeedMps: 0, bounds: null },
    };
}

function extractFromSimFrames({ fields, frames, robotId, joints }) {
    const robots = discoverRobotsInFields(fields);
    const id = robotId ?? robots[0] ?? 'arm';
    const col = name => fields.indexOf(name);
    const tCol = col('t');
    const tx = col(`robot.${id}.tool.x`), ty = col(`robot.${id}.tool.y`), tz = col(`robot.${id}.tool.z`);
    const qx = col(`robot.${id}.tool.qx`), qy = col(`robot.${id}.tool.qy`), qz = col(`robot.${id}.tool.qz`), qw = col(`robot.${id}.tool.qw`);
    const heldCol = col(`robot.${id}.held`);
    const jointNames = joints?.length ? [...joints] : discoverJointsInFields(fields, id);
    const jointCols = jointNames.map(j => [j, col(`robot.${id}.${j}.q`)]).filter(([, c]) => c >= 0);

    const raw = [];
    for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const t = tCol >= 0 && finite(f[tCol]) ? f[tCol] : i / 60;
        const pos = tx >= 0 && ty >= 0 && tz >= 0 && finite(f[tx]) && finite(f[ty]) && finite(f[tz])
            ? [f[tx], f[ty], f[tz]]
            : null;
        const quat = qx >= 0 && qy >= 0 && qz >= 0 && qw >= 0 && finite(f[qx]) && finite(f[qy]) && finite(f[qz]) && finite(f[qw])
            ? [f[qx], f[qy], f[qz], f[qw]]
            : null;
        const jMap = {};
        for (const [name, c] of jointCols) {
            if (finite(f[c])) jMap[name] = f[c];
        }
        const sample = { t: round(t, 6), frameIndex: i, pos, quat, joints: jMap };
        if (heldCol >= 0 && finite(f[heldCol])) sample.held = f[heldCol];
        raw.push(sample);
    }
    return enrichSamples(id, jointCols.map(([n]) => n), raw);
}

function extractFromStateRecords({ states, robotId, joints }) {
    const filtered = states.filter(r => r && (r.kind === 'state' || r.angles || r.joints || r.pos || r.pose || r.tool));
    if (!filtered.length) {
        return {
            robotId,
            joints: joints ? [...joints] : [],
            samples: [],
            stats: { count: 0, durationS: 0, lengthM: 0, maxSpeedMps: 0, meanSpeedMps: 0, bounds: null },
        };
    }
    const timeOf = (r, idx) => {
        if (finite(r.at)) return r.at;
        if (finite(r.t)) return r.t;
        if (typeof r.t === 'string') {
            const ms = Date.parse(r.t);
            if (Number.isFinite(ms)) return ms / 1000;
        }
        return idx / 60;
    };
    const t0 = timeOf(filtered[0], 0);
    const seenJoints = new Set(joints ?? []);
    const raw = filtered.map((r, i) => {
        const jObj = r.angles ?? r.joints ?? r.values?.angles ?? r.values?.joints ?? {};
        const jMap = {};
        for (const [k, v] of Object.entries(jObj)) {
            if (finite(v)) {
                jMap[k] = v;
                seenJoints.add(k);
            }
        }
        const p = r.pos ?? r.tool?.pos ?? r.pose?.pos ?? r.pose?.to ?? null;
        const pos = Array.isArray(p) && p.length === 3 && p.every(finite) ? [...p] : null;
        const q = r.quat ?? r.tool?.quat ?? r.pose?.q ?? null;
        const quat = Array.isArray(q) && q.length === 4 && q.every(finite) ? [...q] : null;
        return { t: round(timeOf(r, i) - t0, 6), frameIndex: i, pos, quat, joints: jMap };
    });
    return enrichSamples(robotId, [...seenJoints], raw);
}

function extractFromCommands({ commands, robotId, joints }) {
    const seenJoints = new Set(joints ?? []);
    const raw = [];
    let idx = 0;
    for (const c of commands) {
        if (!c || typeof c !== 'object') continue;
        if (c.verb === 'trajectory' && Array.isArray(c.waypoints)) {
            const baseAt = finite(c.at) ? c.at : 0;
            for (const w of c.waypoints) {
                const jMap = {};
                for (const [k, v] of Object.entries(w.targets ?? {})) {
                    if (finite(v)) { jMap[k] = v; seenJoints.add(k); }
                }
                const pos = Array.isArray(w.to) && w.to.length === 3 && w.to.every(finite) ? [...w.to] : null;
                const quat = Array.isArray(w.q) && w.q.length === 4 && w.q.every(finite) ? [...w.q] : null;
                raw.push({ t: round(baseAt + (finite(w.at) ? w.at : 0), 6), frameIndex: idx++, pos, quat, joints: jMap });
            }
        } else if (c.verb === 'ik' && Array.isArray(c.target) && c.target.length === 3) {
            raw.push({ t: round(finite(c.at) ? c.at : idx * 0.5, 6), frameIndex: idx++, pos: [...c.target], quat: null, joints: {} });
        } else if (c.verb === 'goal') {
            const jObj = c.angles ?? c.joints ?? {};
            const jMap = {};
            for (const [k, v] of Object.entries(jObj)) {
                if (finite(v)) { jMap[k] = v; seenJoints.add(k); }
            }
            const pos = Array.isArray(c.at) && c.at.length === 3 && c.at.every(finite) ? c.at.map(v => v / 1000) : null;
            raw.push({ t: round(finite(c.t) ? c.t : idx * 0.5, 6), frameIndex: idx++, pos, quat: null, joints: jMap });
        }
    }
    raw.sort((a, b) => a.t - b.t);
    return enrichSamples(robotId, [...seenJoints], raw);
}

function enrichSamples(robotId, joints, raw) {
    let lengthM = 0, maxSpeedMps = 0, speedSum = 0, speedCount = 0;
    let min = null, max = null;
    const samples = raw.map((s, i) => {
        let speedMps = 0, accelMps2 = 0;
        const jointVel = {};
        if (i > 0) {
            const prev = raw[i - 1], dt = s.t - prev.t;
            if (dt > 1e-9) {
                if (s.pos && prev.pos) {
                    const ds = Math.hypot(s.pos[0] - prev.pos[0], s.pos[1] - prev.pos[1], s.pos[2] - prev.pos[2]);
                    lengthM += ds;
                    speedMps = ds / dt;
                    if (speedMps > maxSpeedMps) maxSpeedMps = speedMps;
                    speedSum += speedMps;
                    speedCount++;
                }
                for (const j of joints) {
                    if (finite(s.joints[j]) && finite(prev.joints[j])) {
                        jointVel[j] = round((s.joints[j] - prev.joints[j]) / dt, 5);
                    }
                }
            }
        }
        if (s.pos) {
            if (!min) {
                min = [...s.pos];
                max = [...s.pos];
            } else {
                for (let k = 0; k < 3; k++) {
                    if (s.pos[k] < min[k]) min[k] = s.pos[k];
                    if (s.pos[k] > max[k]) max[k] = s.pos[k];
                }
            }
        }
        return { ...s, speedMps: round(speedMps, 5), accelMps2, jointVel };
    });
    for (let i = 1; i < samples.length; i++) {
        const dt = samples[i].t - samples[i - 1].t;
        if (dt > 1e-9) samples[i].accelMps2 = round((samples[i].speedMps - samples[i - 1].speedMps) / dt, 4);
    }
    const durationS = samples.length >= 2 ? round(samples.at(-1).t - samples[0].t, 6) : 0;
    return {
        robotId,
        joints,
        samples,
        stats: {
            count: samples.length,
            durationS,
            lengthM: round(lengthM, 5),
            maxSpeedMps: round(maxSpeedMps, 5),
            meanSpeedMps: speedCount ? round(speedSum / speedCount, 5) : 0,
            bounds: min && max ? { min, max } : null,
        },
    };
}

/** Interpolate RGB along a multi-stop ramp (`stops`: [{ t, rgb: [r,g,b] }]). */
function rampColor(u, stops) {
    const x = clamp(u, 0, 1);
    for (let i = 1; i < stops.length; i++) {
        const a = stops[i - 1], b = stops[i];
        if (x <= b.t || i === stops.length - 1) {
            const w = b.t > a.t ? (x - a.t) / (b.t - a.t) : 0;
            return [
                a.rgb[0] + (b.rgb[0] - a.rgb[0]) * w,
                a.rgb[1] + (b.rgb[1] - a.rgb[1]) * w,
                a.rgb[2] + (b.rgb[2] - a.rgb[2]) * w,
            ];
        }
    }
    return stops[0].rgb;
}

const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map(c => clamp(Math.round(c * 255), 0, 255).toString(16).padStart(2, '0')).join('');

const VELOCITY_RAMP = [
    { t: 0.0, rgb: [0.06, 0.72, 0.96] }, // precision cyan
    { t: 0.35, rgb: [0.10, 0.85, 0.56] }, // smooth emerald
    { t: 0.70, rgb: [0.98, 0.73, 0.14] }, // fast amber
    { t: 1.0, rgb: [0.98, 0.24, 0.38] }, // peak crimson
];

const ERROR_RAMP = [
    { t: 0.0, rgb: [0.10, 0.84, 0.52] }, // nominal green
    { t: 0.45, rgb: [0.98, 0.76, 0.16] }, // warning amber
    { t: 1.0, rgb: [0.96, 0.18, 0.28] }, // error red
];

/**
 * Assign per-sample RGB + hex colors to a trajectory by `'velocity'` or `'error'` severity.
 * `errorByFrame` (optional Map or Array of error magnitudes in mm) overrides `s.errorMm`.
 */
export function colorTrajectory(samples, { mode = 'velocity', maxSpeedMps = null, maxErrorMm = 12, errorByFrame = null } = {}) {
    const peakSpeed = finite(maxSpeedMps) && maxSpeedMps > 0
        ? maxSpeedMps
        : Math.max(0.05, ...samples.map(s => (finite(s.speedMps) ? s.speedMps : 0)));
    return samples.map((s, idx) => {
        let u = 0;
        if (mode === 'error') {
            const err = errorByFrame instanceof Map
                ? (errorByFrame.get(s.frameIndex ?? idx) ?? 0)
                : Array.isArray(errorByFrame)
                    ? (errorByFrame[idx] ?? 0)
                    : (finite(s.errorMm) ? s.errorMm : 0);
            u = clamp(err / Math.max(1e-3, maxErrorMm), 0, 1);
        } else {
            u = clamp((finite(s.speedMps) ? s.speedMps : 0) / peakSpeed, 0, 1);
        }
        const rgb = rampColor(u, mode === 'error' ? ERROR_RAMP : VELOCITY_RAMP);
        return { ...s, norm: round(u, 4), rgb: rgb.map(c => round(c, 4)), hex: rgbToHex(rgb) };
    });
}

/**
 * Project a 3D world trajectory through a real or simulated camera's intrinsics/extrinsics (`camera` for `cameraOf`)
 * into 2D image coordinates + an SVG overlay string for compositing onto real camera frames.
 *
 * `samples`: [{ t, pos: [x,y,z], hex?, speedMps?, errorMm? }] (or raw `[x,y,z]` arrays).
 * `units`: `'m'` (default, multiplied by 1000 for `cameraOf` which operates in mm) or `'mm'`.
 */
export function projectTrajectoryToImage(samples, camera, { width = 640, height = 480, units = 'm', strokeWidth = 2.5 } = {}) {
    const view = cameraOf(camera, width, height);
    const scale = units === 'mm' ? 1 : 1000;
    const projected = [];
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const pos = Array.isArray(s) ? s : s?.pos;
        if (!pos || pos.length !== 3 || !pos.every(finite)) continue;
        const pMm = [pos[0] * scale, pos[1] * scale, pos[2] * scale];
        const q = view.project(pMm);
        if (!q) {
            projected.push({ index: i, t: s?.t ?? i, x: null, y: null, depthMm: round(view.depthOf(pMm), 2), visible: false, inFrame: false, hex: s?.hex ?? '#0fb8f5' });
            continue;
        }
        const inFrame = q.x >= 0 && q.x <= width && q.y >= 0 && q.y <= height;
        projected.push({
            index: i,
            t: s?.t ?? i,
            x: round(q.x, 2),
            y: round(q.y, 2),
            depthMm: round(q.z, 2),
            visible: true,
            inFrame,
            ...(s?.hex ? { hex: s.hex } : { hex: '#0fb8f5' }),
            ...(finite(s?.speedMps) ? { speedMps: s.speedMps } : {}),
            ...(finite(s?.errorMm) ? { errorMm: s.errorMm } : {}),
        });
    }
    const segments = [];
    for (let i = 1; i < projected.length; i++) {
        const a = projected[i - 1], b = projected[i];
        if (a.visible && b.visible && (a.inFrame || b.inFrame)) {
            segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: b.hex, t: b.t });
        }
    }
    const lines = segments.map(seg => `<line x1="${seg.x1}" y1="${seg.y1}" x2="${seg.x2}" y2="${seg.y2}" stroke="${seg.color}" stroke-width="${strokeWidth}" stroke-linecap="round" />`).join('');
    const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${lines}</svg>`;
    const visibleCount = projected.filter(p => p.visible && p.inFrame).length;
    return { width, height, visibleCount, totalCount: projected.length, points: projected, segments, overlaySvg };
}

/** Linearly interpolate a trajectory (`samples` sorted by `t`) at time `t`, within `maxDtS`. */
function sampleAtTime(samples, t, maxDtS) {
    if (!samples.length) return null;
    if (t < samples[0].t - maxDtS || t > samples.at(-1).t + maxDtS) return null;
    if (samples.length === 1 || t <= samples[0].t) return samples[0];
    if (t >= samples.at(-1).t) return samples.at(-1);
    let lo = 0, hi = samples.length - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].t <= t) lo = mid;
        else hi = mid;
    }
    const a = samples[lo], b = samples[hi], span = b.t - a.t;
    if (span > maxDtS * 4 && Math.min(t - a.t, b.t - t) > maxDtS) return null;
    const u = span > 1e-9 ? clamp((t - a.t) / span, 0, 1) : 0;
    const pos = a.pos && b.pos ? [0, 1, 2].map(k => a.pos[k] + (b.pos[k] - a.pos[k]) * u) : (a.pos ?? b.pos ?? null);
    const joints = {};
    const keys = new Set([...Object.keys(a.joints ?? {}), ...Object.keys(b.joints ?? {})]);
    for (const k of keys) {
        const av = a.joints?.[k], bv = b.joints?.[k];
        if (finite(av) && finite(bv)) joints[k] = av + (bv - av) * u;
        else if (finite(av)) joints[k] = av;
        else if (finite(bv)) joints[k] = bv;
    }
    return { t, pos, joints };
}

/**
 * Synced Twin-vs-Real trajectory comparison: aligns real robot samples against digital twin samples by timestamp
 * and measures 3D spatial divergence (mm) and per-joint angular divergence (rad).
 */
export function compareTwinAndRealTrajectories({ twin, real, maxDtS = 0.05, spatialThresholdMm = 5, jointThresholdRad = 0.05 } = {}) {
    const twinSamples = Array.isArray(twin) ? twin : (twin?.samples ?? []);
    const realSamples = Array.isArray(real) ? real : (real?.samples ?? []);
    const series = [];
    const spatials = [];
    const jointMaxes = [];
    let maxSpatialMm = 0, peakSpatialAt = null;
    let maxJointRad = 0, worstJoint = null, peakJointAt = null;
    let divergedCount = 0;

    for (let i = 0; i < realSamples.length; i++) {
        const r = realSamples[i];
        const tw = sampleAtTime(twinSamples, r.t, maxDtS);
        if (!tw) continue;
        let spatialMm = null;
        if (r.pos && tw.pos) {
            spatialMm = Math.hypot(r.pos[0] - tw.pos[0], r.pos[1] - tw.pos[1], r.pos[2] - tw.pos[2]) * 1000;
            spatials.push(spatialMm);
            if (spatialMm > maxSpatialMm) {
                maxSpatialMm = spatialMm;
                peakSpatialAt = r.t;
            }
        }
        const jointErrorsRad = {};
        let sampleMaxJoint = 0, sampleWorstJoint = null;
        for (const [j, rv] of Object.entries(r.joints ?? {})) {
            const tv = tw.joints?.[j];
            if (!finite(rv) || !finite(tv)) continue;
            const d = Math.abs(rv - tv);
            jointErrorsRad[j] = round(d, 5);
            if (d > sampleMaxJoint) {
                sampleMaxJoint = d;
                sampleWorstJoint = j;
            }
            if (d > maxJointRad) {
                maxJointRad = d;
                worstJoint = j;
                peakJointAt = r.t;
            }
        }
        if (Object.keys(jointErrorsRad).length) jointMaxes.push(sampleMaxJoint);
        const spatialBad = spatialMm !== null && spatialMm > spatialThresholdMm;
        const jointBad = sampleMaxJoint > jointThresholdRad;
        const severity = (spatialMm !== null && spatialMm > spatialThresholdMm * 2) || sampleMaxJoint > jointThresholdRad * 2
            ? 'error'
            : (spatialBad || jointBad) ? 'warning' : 'ok';
        if (spatialBad || jointBad) divergedCount++;
        series.push({
            t: r.t,
            frameIndex: r.frameIndex ?? i,
            realPos: r.pos ?? null,
            twinPos: tw.pos ?? null,
            errorMm: spatialMm === null ? null : round(spatialMm, 3),
            maxJointErrorRad: round(sampleMaxJoint, 5),
            worstJoint: sampleWorstJoint,
            jointErrorsRad,
            severity,
        });
    }

    const sortedSpatial = [...spatials].sort((a, b) => a - b);
    const mean = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    const p95 = arr => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))] : 0;

    return {
        matchedSamples: series.length,
        spatialThresholdMm,
        jointThresholdRad,
        meanSpatialMm: round(mean(spatials), 3),
        p95SpatialMm: round(p95(sortedSpatial), 3),
        maxSpatialMm: round(maxSpatialMm, 3),
        peakSpatialAt,
        meanJointRad: round(mean(jointMaxes), 5),
        maxJointRad: round(maxJointRad, 5),
        worstJoint,
        peakJointAt,
        divergedCount,
        withinTolerance: divergedCount === 0 && series.length > 0,
        series,
    };
}

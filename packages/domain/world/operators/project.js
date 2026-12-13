/**
 * `project`: where a detected thing is (docs/records.md § 3.3, § 6.1). A detection's pixel goes through the camera's
 * intrinsics (the lens's Brown–Conrady distortion undone: hand-eye.js `undistort`) to a ray, the range puts the point on the ray, and the camera's pose puts it
 * in the pose's frame. Monte Carlo: every input is drawn from its uncertainty (`samples`, at least 200) with a seed from
 * the input keys, and each axis' sd is the sample's. The value is the nominal projection (no sampling bias).
 *
 * The newest intrinsics, pose and range no newer than the detection are used (as of). A pose or range older than the
 * detection drifts: `poseDrift` (m per √s) and `rangeDrift` (m per √s); without one, the gap makes the position's
 * uncertainty unknown, and the record says `extrapolated`.
 */
import { drift, MIN_SAMPLES, sample, toSd } from '../quality.js';
import { atMs, entryOf, hashKeys, output, show, uFormOf } from './common.js';
import { undistort } from '../hand-eye.js';

/** The rotation matrix of a unit quaternion [w, x, y, z]. */
function quatMatrix([w, x, y, z]) {
    const n = Math.hypot(w, x, y, z) || 1;
    [w, x, y, z] = [w / n, x / n, y / n, z / n];
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ];
}

/** The rotation matrix of a rotation vector (Rodrigues). */
function rotvecMatrix([a, b, c]) {
    const th = Math.hypot(a, b, c);
    if (th < 1e-15) return [[1, -c, b], [c, 1, -a], [-b, a, 1]];
    const [kx, ky, kz] = [a / th, b / th, c / th];
    const s = Math.sin(th), v = 1 - Math.cos(th);
    return [
        [1 + v * (kx * kx - 1), kx * ky * v - kz * s, kx * kz * v + ky * s],
        [ky * kx * v + kz * s, 1 + v * (ky * ky - 1), ky * kz * v - kx * s],
        [kz * kx * v - ky * s, kz * ky * v + kx * s, 1 + v * (kz * kz - 1)],
    ];
}

const mul = (m, v) => m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const mulM = (a, b) => a.map(row => [0, 1, 2].map(j => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));

/** The point of pixel [u, v] at `distance` along its ray, in the pose's frame. */
export function projectPixel({ px, fx, fy, cx, cy, k1 = 0, k2 = 0, k3 = 0, p1 = 0, p2 = 0, position, orientation, tilt = [0, 0, 0], distance }) {
    const [x, y] = undistort({ k1, k2, k3, p1, p2 }, (px[0] - cx) / fx, (px[1] - cy) / fy);
    const n = Math.hypot(x, y, 1);
    const pc = [(x / n) * distance, (y / n) * distance, (1 / n) * distance];
    const r = mulM(quatMatrix(orientation), rotvecMatrix(tilt));
    const pw = mul(r, pc);
    return [pw[0] + position[0], pw[1] + position[1], pw[2] + position[2]];
}

/** A list field's per-element uncertainty forms (one form for all, or a list). */
function listU(record, field, n) {
    const u = uFormOf(record, field);
    return Array.isArray(u) ? u.slice(0, n) : new Array(n).fill(u);
}

const newestAsOf = (held, t) => [...held].reverse().find(h => h.t <= t) ?? null;
const KEEP = 16;

export default {
    id: 'project',
    describe: 'A position from a camera detection, the camera\'s intrinsics and pose, and a range along the ray',
    inputs: { detection: 'vision.detection', intrinsics: 'sense.camera-intrinsics', pose: 'sense.pose', 'range?': 'sense.range' },
    params: { samples: 'integer?', poseDrift: 'number?', rangeDrift: 'number?', distance: 'number?' },
    output: ['sense.position'],
    propagation: 'monte-carlo',
    init: () => ({ intrinsics: [], pose: [], range: [] }),
    step(state, input, params = {}) {
        const { port, record } = input;
        const t = atMs(record.at);
        if (port !== 'detection') {
            const list = state[port];
            if (!list) return { state, out: [] };
            list.push({ t, record: { key: record.key, class: record.class, at: record.at, data: record.data, quality: record.quality }, entry: entryOf(input) });
            list.sort((a, b) => a.t - b.t);
            if (list.length > KEEP) list.splice(0, list.length - KEEP);
            return { state, out: [] };
        }
        const intr = newestAsOf(state.intrinsics, t), pose = newestAsOf(state.pose, t), range = newestAsOf(state.range, t);
        const px = record.data?.px;
        if (!intr || !pose || !Array.isArray(px) || px.length !== 2) return { state, out: [] };
        if (!range && !(params.distance > 0)) return { state, out: [] };
        const k = intr.record.data;
        const p = pose.record.data;
        const distance = range ? range.record.data.distance : params.distance;
        const flags = [];
        // As-of inputs older than the detection drift over the gap.
        const poseAge = (t - pose.t) / 1000, rangeAge = range ? (t - range.t) / 1000 : 0;
        if (poseAge > 0 || rangeAge > 0) flags.push('extrapolated');
        const posU = listU(pose.record, 'position', 3).map(u => {
            const sd = drift(toSd(u, 0), { dtSeconds: poseAge, d: params.poseDrift });
            return sd === null ? 'unknown' : { sd };
        });
        const rangeSd = range ? drift(toSd(uFormOf(range.record, 'distance'), distance), { dtSeconds: rangeAge, d: params.rangeDrift }) : 0;
        const tiltU = listU(pose.record, 'orientation', 3);
        const inputs = [
            { value: px, u: listU(record, 'px', 2) },
            { value: [k.fx, k.fy, k.cx, k.cy, k.k1, k.k2], u: ['fx', 'fy', 'cx', 'cy', 'k1', 'k2'].map(f => uFormOf(intr.record, f)) },
            { value: p.position, u: posU },
            { value: [0, 0, 0], u: tiltU },
            { value: distance, u: rangeSd === null ? 'unknown' : { sd: rangeSd } },
            // The lens's other terms, when its intrinsics give them; an absent term is exactly 0.
            { value: ['k3', 'p1', 'p2'].map(f => k[f] ?? 0), u: ['k3', 'p1', 'p2'].map(f => k[f] === undefined ? 'exact' : uFormOf(intr.record, f)) },
        ];
        const f = ([pxv, kv, pos, tilt, d, more]) => projectPixel({ px: pxv, fx: kv[0], fy: kv[1], cx: kv[2], cy: kv[3], k1: kv[4], k2: kv[5], k3: more[0], p1: more[1], p2: more[2], position: pos, orientation: p.orientation, tilt, distance: d });
        const nominal = f(inputs.map(i => i.value));
        const entries = [entryOf(input), intr.entry, pose.entry, ...(range ? [range.entry] : [])];
        const mc = sample(f, inputs, { n: Math.max(MIN_SAMPLES, params.samples ?? 1000), keys: entries.map(e => e.key) });
        const [x, y, z] = nominal;
        return {
            state,
            out: [output({
                key: `project:${record.at}:${hashKeys(entries.map(e => e.key))}`,
                cls: 'sense.position',
                at: record.at,
                about: record.about,
                title: `${record.data.label ?? 'detection'} at (${show(x)}, ${show(y)}, ${show(z)}) m in ${p.frame}`,
                data: { x, y, z, frame: p.frame, label: record.data.label ?? null },
                u: mc ? { x: mc.sd[0], y: mc.sd[1], z: mc.sd[2] } : { x: null, y: null, z: null },
                entries,
                flags,
            })],
        };
    },
};

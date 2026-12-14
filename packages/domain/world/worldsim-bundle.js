/**
 * Versioned Portable WorldSim Bundle Contract (`commandagi.worldsim-bundle.v1`).
 *
 * Pure ES module — zero DOM, zero Node builtins, zero external dependencies.
 * Allows CommandAGI's host evaluator to export validated, editable `.3d.tsx`
 * designs into a deterministic, integrity-checked transport consumable offline
 * by both CommandAGI and standalone WorldSim runtimes without re-implementing
 * a TSX parser.
 */

export const WORLDSIM_BUNDLE_SCHEMA = 'commandagi.worldsim-bundle.v1';

export const REQUIRED_BUNDLE_FIELDS = Object.freeze([
    'schema',
    'document',
    'units',
    'bodies',
    'links',
    'stations',
    'materials',
    'assets',
    'cameras',
    'variants',
    'sourceMap',
    'asymmetricCalibrationCheck',
    'bundleDigest',
]);

export const OPTIONAL_BUNDLE_FIELDS = Object.freeze([
    'scene',
    'task',
    'createdAt',
    'generator',
]);

const ALL_ALLOWED_BUNDLE_FIELDS = new Set([...REQUIRED_BUNDLE_FIELDS, ...OPTIONAL_BUNDLE_FIELDS]);

const round = (v, k = 1e9) => (Number.isFinite(v) ? Math.round(v * k) / k : v);

// ── Pure-JS FIPS 180-4 SHA-256 (synchronous, zero Node/WebCrypto deps) ──────
const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
}

function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return new TextEncoder().encode(String(input));
}

/** Deterministic SHA-256 hex digest (64 lowercase hex characters). */
export function sha256Hex(input) {
    const data = toBytes(input);
    const bitLenHi = Math.floor((data.length * 8) / 0x100000000);
    const bitLenLo = (data.length * 8) >>> 0;
    const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(data);
    buf[data.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, bitLenHi, false);
    view.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < paddedLen; off += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => x.toString(16).padStart(8, '0')).join('');
}

/** Canonical deterministic JSON string (sorted object keys recursively). */
export function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// ── Geometry / Coordinate-Basis Math ────────────────────────────────────────
const DEG = Math.PI / 180;

function eulerZYXToQuatXYZW(yawDeg, pitchDeg, rollDeg) {
    const cy = Math.cos((yawDeg * DEG) * 0.5), sy = Math.sin((yawDeg * DEG) * 0.5);
    const cp = Math.cos((pitchDeg * DEG) * 0.5), sp = Math.sin((pitchDeg * DEG) * 0.5);
    const cr = Math.cos((rollDeg * DEG) * 0.5), sr = Math.sin((rollDeg * DEG) * 0.5);
    // Intrinsic Z-Y-X: q = q_z(yaw) * q_y(pitch) * q_x(roll), stored as [x, y, z, w]
    const x = sr * cp * cy - cr * sp * sy;
    const y = cr * sp * cy + sr * cp * sy;
    const z = cr * cp * sy - sr * sp * cy;
    const w = cr * cp * cy + sr * sp * sy;
    const n = Math.hypot(x, y, z, w);
    return [x / n, y / n, z / n, w / n];
}

function eulerZYXToMat3(yawDeg, pitchDeg, rollDeg) {
    const cy = Math.cos(yawDeg * DEG), sy = Math.sin(yawDeg * DEG);
    const cp = Math.cos(pitchDeg * DEG), sp = Math.sin(pitchDeg * DEG);
    const cr = Math.cos(rollDeg * DEG), sr = Math.sin(rollDeg * DEG);
    return [
        [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
        [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
        [-sp, cp * sr, cp * cr],
    ];
}

function quatXYZWToMat3([x, y, z, w]) {
    const xx = x * x, yy = y * y, zz = z * z;
    const xy = x * y, xz = x * z, yz = y * z;
    const wx = w * x, wy = w * y, wz = w * z;
    return [
        [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
        [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
        [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
    ];
}

function mat3MulVec(M, v) {
    return [
        M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
        M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
        M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
    ];
}

function mat3Det(M) {
    return (
        M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
        M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
        M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])
    );
}

function rotateByQuatXYZW([qx, qy, qz, qw], [vx, vy, vz]) {
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

/** Convert Z-up right-handed vector to Y-up glTF right-handed vector: (x, y, z)_Zup -> (x, z, -y)_Yup. */
function zUpToYUp([x, y, z]) {
    return [x, z, -y];
}

/** Inverse glTF conversion: (x, y, z)_Yup -> (x, -z, y)_Zup. */
function yUpToZUp([x, y, z]) {
    return [x, -z, y];
}

/**
 * Asymmetric Calibration Part Check:
 * Constructs an asymmetric L-bracket (120 x 70 x 45 mm) with an off-center
 * local pivot/datum [31, -17, 11] mm and non-trivial orientation
 * (yaw=37 deg, pitch=-19 deg, roll=23 deg) to prove:
 *   1. Exact mm <-> m scaling conversion
 *   2. Right-handed Z-up coordinate basis (det(R) = +1)
 *   3. Local pivot offset consistency
 *   4. Quaternion [x, y, z, w] ordering parity vs 3x3 rotation matrix
 *   5. Z-up <-> Y-up (glTF) round-trip basis invariance
 * All to < 1e-9 m! Also proves that quaternion order swap [w,x,y,z] fails loudly.
 */
export function runAsymmetricCalibrationCheck() {
    const dimensionsMm = [120, 70, 45];
    const pivotMm = [31, -17, 11];
    const worldPosMm = [642.5, -318.25, 815.75];
    const anglesDeg = { yaw: 37, pitch: -19, roll: 23 };

    const q = eulerZYXToQuatXYZW(anglesDeg.yaw, anglesDeg.pitch, anglesDeg.roll);
    const R_euler = eulerZYXToMat3(anglesDeg.yaw, anglesDeg.pitch, anglesDeg.roll);
    const R_quat = quatXYZWToMat3(q);

    // 1. Right-handed orthogonality check
    const det = mat3Det(R_quat);
    let matDiffFrob = 0;
    let orthoErrFrob = 0;
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            const d = R_euler[i][j] - R_quat[i][j];
            matDiffFrob += d * d;
            const rt = R_quat[0][i] * R_quat[0][j] + R_quat[1][i] * R_quat[1][j] + R_quat[2][i] * R_quat[2][j];
            const id = i === j ? 1 : 0;
            orthoErrFrob += (rt - id) * (rt - id);
        }
    }
    matDiffFrob = Math.sqrt(matDiffFrob);
    orthoErrFrob = Math.sqrt(orthoErrFrob);

    // 2. Asymmetric L-bracket vertices in local CAD mm frame (with a step notch so X, Y, Z are all distinct)
    const [L, W, H] = dimensionsMm;
    const localPtsMm = [
        [0, 0, 0],
        [L, 0, 0],
        [L, 28, 0],
        [42, 28, 0],
        [42, W, 0],
        [0, W, 0],
        [0, 0, H],
        [L, 0, H],
        [42, W, H],
        [0, W, 19], // asymmetric chamfer height
        pivotMm,
    ];

    const worldPosM = worldPosMm.map(v => v * 0.001);
    const pivotM = pivotMm.map(v => v * 0.001);

    let maxQuatVsMatErrM = 0;
    let maxMmToMRoundTripErrM = 0;
    let maxGltfRoundTripErrM = 0;
    let maxSwappedQuatErrM = 0;

    // Deliberately swapped quaternion [w, x, y, z] to prove non-vacuous ordering sensitivity
    const swappedQ = [q[3], q[0], q[1], q[2]];

    const transformedPointsM = [];
    for (const ptMm of localPtsMm) {
        // Authoring path (mm -> pivot-centered mm -> rotate -> translate mm -> convert to m)
        const relMm = [ptMm[0] - pivotMm[0], ptMm[1] - pivotMm[1], ptMm[2] - pivotMm[2]];
        const rotMmMat = mat3MulVec(R_euler, relMm);
        const worldFromMmPathM = [
            (worldPosMm[0] + rotMmMat[0]) * 0.001,
            (worldPosMm[1] + rotMmMat[1]) * 0.001,
            (worldPosMm[2] + rotMmMat[2]) * 0.001,
        ];

        // Engine path (convert to m first -> pivot-centered m -> rotate by [x,y,z,w] quat -> translate m)
        const ptM = [ptMm[0] * 0.001, ptMm[1] * 0.001, ptMm[2] * 0.001];
        const relM = [ptM[0] - pivotM[0], ptM[1] - pivotM[1], ptM[2] - pivotM[2]];
        const rotMQuat = rotateByQuatXYZW(q, relM);
        const worldFromMPathM = [
            worldPosM[0] + rotMQuat[0],
            worldPosM[1] + rotMQuat[1],
            worldPosM[2] + rotMQuat[2],
        ];

        const errQuatVsMat = Math.hypot(
            worldFromMmPathM[0] - worldFromMPathM[0],
            worldFromMmPathM[1] - worldFromMPathM[1],
            worldFromMmPathM[2] - worldFromMPathM[2],
        );
        if (errQuatVsMat > maxQuatVsMatErrM) maxQuatVsMatErrM = errQuatVsMat;

        // Round-trip m -> mm -> m
        const roundTripM = worldFromMPathM.map(v => (v * 1000) * 0.001);
        const errRt = Math.hypot(
            roundTripM[0] - worldFromMPathM[0],
            roundTripM[1] - worldFromMPathM[1],
            roundTripM[2] - worldFromMPathM[2],
        );
        if (errRt > maxMmToMRoundTripErrM) maxMmToMRoundTripErrM = errRt;

        // Z-up -> Y-up (glTF) -> Z-up round trip
        const gltfRt = yUpToZUp(zUpToYUp(worldFromMPathM));
        const errGltf = Math.hypot(
            gltfRt[0] - worldFromMPathM[0],
            gltfRt[1] - worldFromMPathM[1],
            gltfRt[2] - worldFromMPathM[2],
        );
        if (errGltf > maxGltfRoundTripErrM) maxGltfRoundTripErrM = errGltf;

        // Swapped [w,x,y,z] negative verification
        const rotSwapped = rotateByQuatXYZW(swappedQ, relM);
        const errSwapped = Math.hypot(
            rotSwapped[0] - rotMQuat[0],
            rotSwapped[1] - rotMQuat[1],
            rotSwapped[2] - rotMQuat[2],
        );
        if (errSwapped > maxSwappedQuatErrM) maxSwappedQuatErrM = errSwapped;

        transformedPointsM.push(worldFromMPathM.map(v => round(v, 1e12)));
    }

    const maxErrorM = Math.max(maxQuatVsMatErrM, maxMmToMRoundTripErrM, maxGltfRoundTripErrM);
    const toleranceM = 1e-9;
    const passed =
        maxErrorM < toleranceM &&
        Math.abs(det - 1.0) < 1e-12 &&
        orthoErrFrob < 1e-12 &&
        matDiffFrob < 1e-12 &&
        maxSwappedQuatErrM > 0.01;

    return {
        partId: 'calibration-asymmetric-l-bracket',
        passed,
        toleranceM,
        maxErrorM,
        maxQuatVsMatErrM,
        maxMmToMRoundTripErrM,
        gltfRoundTripMaxErrorM: maxGltfRoundTripErrM,
        handednessDet: det,
        orthogonalityError: orthoErrFrob,
        matrixParityError: matDiffFrob,
        negativeSwappedQuatErrorM: round(maxSwappedQuatErrM, 1e6),
        unitBasis: 'z-up-right-handed',
        quaternionOrder: 'xyzw',
        dimensionsMm,
        pivotMm,
        worldPositionMm: worldPosMm,
        anglesDeg,
        quaternionXYZW: q.map(v => round(v, 1e12)),
        samplePointCount: localPtsMm.length,
        transformedSampleDigest: sha256Hex(canonicalJson(transformedPointsM)),
    };
}

function buildCameraIntrinsicExtrinsic(cam, idx) {
    const width = Number(cam.width ?? 960);
    const height = Number(cam.height ?? 540);
    const fovDeg = Number(cam.fov_deg ?? cam.fovDeg ?? 45);
    const fy = (height * 0.5) / Math.tan((fovDeg * 0.5) * DEG);
    const fx = fy;
    const cx = width * 0.5;
    const cy = height * 0.5;

    const lookat = Array.isArray(cam.lookat_m) && cam.lookat_m.length === 3 ? cam.lookat_m : [0, 0, 0.9];
    const dist = Number(cam.distance_m ?? 2.6);
    const az = Number(cam.azimuth_deg ?? 300) * DEG;
    const el = Number(cam.elevation_deg ?? -18) * DEG;
    const position_m = Array.isArray(cam.position_m) && cam.position_m.length === 3
        ? cam.position_m
        : [
            round(lookat[0] + dist * Math.cos(el) * Math.cos(az), 1e6),
            round(lookat[1] + dist * Math.cos(el) * Math.sin(az), 1e6),
            round(lookat[2] - dist * Math.sin(el), 1e6),
        ];

    return {
        id: cam.id ?? `cam-${idx}`,
        intrinsics: {
            width,
            height,
            fovDeg,
            fx: round(fx, 1e4),
            fy: round(fy, 1e4),
            cx: round(cx, 1e4),
            cy: round(cy, 1e4),
        },
        extrinsics: {
            position_m,
            lookat_m: lookat,
            up: [0, 0, 1],
            distance_m: dist,
            azimuth_deg: Number(cam.azimuth_deg ?? 300),
            elevation_deg: Number(cam.elevation_deg ?? -18),
        },
    };
}

/**
 * Compute the bundle content digest (SHA-256 of canonical bundle payload without `bundleDigest`).
 */
export function computeBundleDigest(bundle) {
    const { bundleDigest: _ignored, ...payload } = bundle;
    void _ignored;
    return sha256Hex(canonicalJson(payload));
}

/**
 * Build a validated `commandagi.worldsim-bundle.v1` portable bundle from an
 * evaluated CommandAGI design/task.
 */
export function buildWorldSimBundle({
    documentId,
    name,
    address,
    revision = 'working-tree',
    design,
    scene,
    task = null,
    assets = [],
    materials = {},
    cameras = null,
    variants = [],
    sourceMap = {},
    createdAt = null,
    generator = 'scripts/worldsim/portable-bundle.mjs',
} = {}) {
    const effectiveScene = scene ?? design?.scene ?? { bodies: [], constraints: [] };
    const unitList = (design?.units ?? []).map(u => ({
        id: u.uid ?? u.id,
        name: u.name ?? (u.uid ?? u.id),
        device: u.device,
        deviceAddress: u.deviceAddress ?? u.device,
        domain: u.domain ?? 'mechanical',
        position_mm: u.position ?? [0, 0, 0],
        position_m: (u.position ?? [0, 0, 0]).map(v => round(v * 0.001, 1e6)),
        rotation_rad: Number(u.rotation ?? 0),
        quaternion_xyzw: [0, 0, round(Math.sin(Number(u.rotation ?? 0) * 0.5), 1e9), round(Math.cos(Number(u.rotation ?? 0) * 0.5), 1e9)],
        ...(u.inputs ? { inputs: u.inputs } : {}),
    }));

    const bodyList = (effectiveScene.bodies ?? []).map(b => ({
        id: b.id,
        type: b.type ?? 'dynamic',
        shape: b.shape,
        at_m: b.at ?? [0, 0, 0],
        rot_xyzw: b.rot ?? [0, 0, 0, 1],
        ...(b.mass !== undefined ? { mass_kg: b.mass } : {}),
        ...(b.friction !== undefined ? { friction: b.friction } : {}),
        ...(b.color ? { color: b.color } : {}),
        ...(b.material ? { material: b.material } : {}),
    }));

    const linkList = (effectiveScene.constraints ?? []).map(c => ({
        id: c.id,
        type: c.type,
        parentBodyId: c.a,
        childBodyId: c.b,
        axis: c.axis ?? [0, 0, 1],
        anchor_a_m: c.anchor_a ?? [0, 0, 0],
        anchor_b_m: c.anchor_b ?? [0, 0, 0],
        ...(c.limits ? { limits: c.limits } : {}),
        ...(c.motor ? { motor: c.motor } : {}),
    }));

    const stationList = (task?.machines ?? []).map(m => {
        const bodyRefs = [];
        for (const k of ['door', 'start', 'latch', 'clamp', 'head']) {
            if (!m[k]) continue;
            if (Array.isArray(m[k].bodies)) bodyRefs.push(...m[k].bodies);
            if (typeof m[k].body === 'string') bodyRefs.push(m[k].body);
            if (typeof m[k].button?.body === 'string') bodyRefs.push(m[k].button.body);
        }
        return {
            id: m.id,
            kind: m.kind,
            program: m.program ?? null,
            cycle_s: m.cycle_s ?? null,
            fixture: m.fixture ?? null,
            bodyRefs: [...new Set(bodyRefs)],
            operate: m.operate ?? null,
        };
    });

    const rawCameras = cameras ?? task?.camera ?? [{ id: 'overview', lookat_m: [0.3, -0.2, 0.95], distance_m: 2.6, azimuth_deg: 300, elevation_deg: -18, width: 960, height: 540 }];
    const cameraList = rawCameras.map((c, i) => buildCameraIntrinsicExtrinsic(c, i));

    const variantList = variants.length
        ? variants
        : (task?.randomize ?? []).map((r, i) => ({ id: `variant-${i}`, ...r }));

    const calibrationCheck = runAsymmetricCalibrationCheck();

    const bundle = {
        schema: WORLDSIM_BUNDLE_SCHEMA,
        document: {
            id: documentId ?? task?.id ?? design?.name ?? 'unnamed-document',
            name: name ?? design?.name ?? task?.title ?? 'Unnamed Design',
            address: address ?? design?.address ?? 'local://unnamed',
            revision,
            unitSystem: {
                length: 'm',
                authoredDesignLength: 'mm',
                upAxis: 'Z',
                handedness: 'right',
                quaternionOrder: 'xyzw',
            },
        },
        units: unitList,
        bodies: bodyList,
        links: linkList,
        stations: stationList,
        materials,
        assets: assets.map(a => ({
            address: a.address,
            relativePath: a.relativePath ?? null,
            role: a.role ?? 'asset',
            sha256: a.sha256,
            bytes: Number(a.bytes ?? 0),
            license: a.license ?? 'project-internal',
            attribution: a.attribution ?? 'CommandAGI',
            required: a.required !== false,
            fallbackPolicy: a.fallbackPolicy ?? 'fail_hard',
        })),
        cameras: cameraList,
        variants: variantList,
        sourceMap,
        asymmetricCalibrationCheck: calibrationCheck,
        scene: effectiveScene,
        ...(task ? { task } : {}),
        ...(createdAt ? { createdAt } : {}),
        generator,
    };

    bundle.bundleDigest = computeBundleDigest(bundle);
    return bundle;
}

/**
 * Validate a `commandagi.worldsim-bundle.v1` bundle: schema fields, coordinate
 * conventions, asymmetric calibration check, ID uniqueness, dangling references,
 * transform finiteness, bundle self-digest, and SHA-256 content hashes of assets.
 */
export function verifyBundleIntegrity(bundle, { assetBytesByAddress = null, readAssetBytes = null, allowMissing = false } = {}) {
    const errors = [];
    const warnings = [];
    let checkedAssets = 0;
    let verifiedHashes = 0;

    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
        return { ok: false, errors: [{ code: 'invalid_bundle', message: 'Bundle must be a JSON object' }], warnings, checkedAssets, verifiedHashes, bundleDigestMatch: false };
    }

    if (bundle.schema !== WORLDSIM_BUNDLE_SCHEMA) {
        errors.push({ code: 'invalid_schema', message: `Expected schema "${WORLDSIM_BUNDLE_SCHEMA}", got "${String(bundle.schema)}"` });
    }

    // Reject missing required fields and unknown top-level fields
    for (const f of REQUIRED_BUNDLE_FIELDS) {
        if (!(f in bundle) || bundle[f] === undefined || bundle[f] === null) {
            errors.push({ code: 'missing_required_field', field: f, message: `Missing required bundle field "${f}"` });
        }
    }
    for (const k of Object.keys(bundle)) {
        if (!ALL_ALLOWED_BUNDLE_FIELDS.has(k)) {
            errors.push({ code: 'unknown_field', field: k, message: `Unknown top-level bundle field "${k}"` });
        }
    }

    // Coordinate convention checks
    const us = bundle.document?.unitSystem;
    if (!us || us.length !== 'm' || us.upAxis !== 'Z' || us.handedness !== 'right' || us.quaternionOrder !== 'xyzw') {
        errors.push({ code: 'invalid_unit_system', message: 'Bundle unitSystem must declare length="m", upAxis="Z", handedness="right", quaternionOrder="xyzw"' });
    }

    // Calibration check
    const cal = bundle.asymmetricCalibrationCheck;
    if (!cal || cal.passed !== true || !(typeof cal.maxErrorM === 'number' && cal.maxErrorM < 1e-9)) {
        errors.push({ code: 'calibration_failed', message: `Asymmetric calibration check did not pass (< 1e-9 m): maxErrorM=${cal?.maxErrorM}` });
    }

    // Unique IDs + transform checks
    const unitIds = new Set();
    for (const u of Array.isArray(bundle.units) ? bundle.units : []) {
        if (!u?.id || typeof u.id !== 'string') {
            errors.push({ code: 'invalid_unit', message: 'Unit missing string id' });
            continue;
        }
        if (unitIds.has(u.id)) errors.push({ code: 'duplicate_unit_id', id: u.id, message: `Duplicate unit id "${u.id}"` });
        unitIds.add(u.id);
        if (!Array.isArray(u.position_m) || u.position_m.length !== 3 || !u.position_m.every(Number.isFinite)) {
            errors.push({ code: 'invalid_transform', id: u.id, message: `Unit "${u.id}" has invalid position_m` });
        }
    }

    const bodyIds = new Set();
    for (const b of Array.isArray(bundle.bodies) ? bundle.bodies : []) {
        if (!b?.id || typeof b.id !== 'string') {
            errors.push({ code: 'invalid_body', message: 'Body missing string id' });
            continue;
        }
        if (bodyIds.has(b.id)) errors.push({ code: 'duplicate_body_id', id: b.id, message: `Duplicate body id "${b.id}"` });
        bodyIds.add(b.id);
        if (!Array.isArray(b.at_m) || b.at_m.length !== 3 || !b.at_m.every(Number.isFinite)) {
            errors.push({ code: 'invalid_transform', id: b.id, message: `Body "${b.id}" has invalid at_m` });
        }
        if (b.rot_xyzw) {
            if (!Array.isArray(b.rot_xyzw) || b.rot_xyzw.length !== 4 || !b.rot_xyzw.every(Number.isFinite)) {
                errors.push({ code: 'invalid_quaternion', id: b.id, message: `Body "${b.id}" has invalid rot_xyzw` });
            } else {
                const n = Math.hypot(...b.rot_xyzw);
                if (Math.abs(n - 1) > 1e-3) {
                    errors.push({ code: 'unnormalized_quaternion', id: b.id, message: `Body "${b.id}" quaternion norm is ${n}` });
                }
            }
        }
    }

    // Dangling link references
    const linkIds = new Set();
    for (const l of Array.isArray(bundle.links) ? bundle.links : []) {
        if (!l?.id) {
            errors.push({ code: 'invalid_link', message: 'Link missing id' });
            continue;
        }
        if (linkIds.has(l.id)) errors.push({ code: 'duplicate_link_id', id: l.id, message: `Duplicate link id "${l.id}"` });
        linkIds.add(l.id);
        if (l.parentBodyId && !bodyIds.has(l.parentBodyId)) {
            errors.push({ code: 'dangling_id', id: l.id, ref: l.parentBodyId, message: `Link "${l.id}" references unknown parentBodyId "${l.parentBodyId}"` });
        }
        if (l.childBodyId && !bodyIds.has(l.childBodyId)) {
            errors.push({ code: 'dangling_id', id: l.id, ref: l.childBodyId, message: `Link "${l.id}" references unknown childBodyId "${l.childBodyId}"` });
        }
    }

    // Dangling station body references
    const stationIds = new Set();
    for (const s of Array.isArray(bundle.stations) ? bundle.stations : []) {
        if (!s?.id) {
            errors.push({ code: 'invalid_station', message: 'Station missing id' });
            continue;
        }
        if (stationIds.has(s.id)) errors.push({ code: 'duplicate_station_id', id: s.id, message: `Duplicate station id "${s.id}"` });
        stationIds.add(s.id);
        for (const ref of s.bodyRefs ?? []) {
            if (!bodyIds.has(ref)) {
                errors.push({ code: 'dangling_id', id: s.id, ref, message: `Station "${s.id}" references unknown body "${ref}"` });
            }
        }
    }

    // Bundle self-digest verification
    let bundleDigestMatch = false;
    if (typeof bundle.bundleDigest === 'string' && /^[a-f0-9]{64}$/.test(bundle.bundleDigest)) {
        const expected = computeBundleDigest(bundle);
        bundleDigestMatch = expected === bundle.bundleDigest;
        if (!bundleDigestMatch) {
            errors.push({
                code: 'bundle_digest_mismatch',
                expected,
                actual: bundle.bundleDigest,
                message: `Bundle digest mismatch (tampered or stale bundleDigest)`,
            });
        }
    } else {
        errors.push({ code: 'invalid_bundle_digest', message: 'bundleDigest must be a 64-char hex SHA-256 string' });
    }

    // Asset hash & missing asset verification
    const getBytes = asset => {
        if (assetBytesByAddress) {
            if (assetBytesByAddress instanceof Map) {
                if (assetBytesByAddress.has(asset.address)) return assetBytesByAddress.get(asset.address);
                if (asset.relativePath && assetBytesByAddress.has(asset.relativePath)) return assetBytesByAddress.get(asset.relativePath);
            } else if (typeof assetBytesByAddress === 'object') {
                if (Object.hasOwn(assetBytesByAddress, asset.address)) return assetBytesByAddress[asset.address];
                if (asset.relativePath && Object.hasOwn(assetBytesByAddress, asset.relativePath)) return assetBytesByAddress[asset.relativePath];
            }
        }
        if (typeof readAssetBytes === 'function') {
            return readAssetBytes(asset);
        }
        return undefined;
    };

    const verifyHashesEnabled = Boolean(assetBytesByAddress || readAssetBytes);
    for (const asset of Array.isArray(bundle.assets) ? bundle.assets : []) {
        checkedAssets += 1;
        if (!asset?.address || typeof asset.address !== 'string') {
            errors.push({ code: 'invalid_asset', message: 'Asset entry missing address' });
            continue;
        }
        if (typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
            errors.push({ code: 'invalid_asset_hash', address: asset.address, message: `Asset "${asset.address}" has invalid sha256` });
            continue;
        }
        if (!asset.license) {
            warnings.push({ code: 'missing_license', address: asset.address, message: `Asset "${asset.address}" lacks explicit license metadata` });
        }

        if (verifyHashesEnabled) {
            const bytes = getBytes(asset);
            if (bytes === null || bytes === undefined) {
                if (asset.required !== false && !allowMissing) {
                    errors.push({
                        code: 'missing_required_asset',
                        address: asset.address,
                        message: `Required asset "${asset.address}" is missing`,
                    });
                } else {
                    warnings.push({
                        code: 'missing_optional_asset',
                        address: asset.address,
                        message: `Asset "${asset.address}" not present locally (allowed)`,
                    });
                }
            } else {
                const actualHash = sha256Hex(bytes);
                if (actualHash !== asset.sha256) {
                    errors.push({
                        code: 'asset_hash_mismatch',
                        address: asset.address,
                        expected: asset.sha256,
                        actual: actualHash,
                        message: `Asset "${asset.address}" SHA-256 mismatch (expected ${asset.sha256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...)`,
                    });
                } else {
                    verifiedHashes += 1;
                }
            }
        }
    }

    return {
        ok: errors.length === 0,
        errors,
        warnings,
        checkedAssets,
        verifiedHashes,
        bundleDigestMatch,
    };
}

function maxPoseDiff(posesA = {}, posesB = {}) {
    const keysA = Object.keys(posesA).sort();
    const keysB = Object.keys(posesB).sort();
    if (keysA.length !== keysB.length || keysA.some((k, i) => k !== keysB[i])) {
        return { keysMatch: false, maxPosErrM: Infinity, maxQuatErr: Infinity };
    }
    let maxPosErrM = 0;
    let maxQuatErr = 0;
    for (const k of keysA) {
        const a = posesA[k], b = posesB[k];
        if (!a?.p || !b?.p) continue;
        const dp = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
        if (dp > maxPosErrM) maxPosErrM = dp;
        if (a.q && b.q) {
            // Account for q and -q representing the same rotation
            const dot = Math.abs(a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3]);
            const dq = Math.sqrt(Math.max(0, 2 - 2 * Math.min(1, dot)));
            if (dq > maxQuatErr) maxQuatErr = dq;
        }
    }
    return { keysMatch: true, maxPosErrM, maxQuatErr };
}

/**
 * Compute deterministic SHA-256 digest of a sorted event list.
 */
export function sortedEventsDigest(events = []) {
    const sorted = [...events].sort((a, b) => {
        const ta = Number(a.t ?? a.at ?? 0), tb = Number(b.t ?? b.at ?? 0);
        if (ta !== tb) return ta - tb;
        return canonicalJson(a).localeCompare(canonicalJson(b));
    });
    return sha256Hex(canonicalJson(sorted));
}

/**
 * Compare two independent SimEngine runs instantiated from the same portable
 * bundle and seed to prove consumer parity across transforms, contacts, actor
 * IDs, first significant event, keyframe poses, outcome, and sorted event digest.
 */
export function compareEngineParity(runA, runB, { posTolM = 1e-6, quatTol = 1e-6 } = {}) {
    const diffs = [];

    const actorsA = [...(runA.actorIds ?? [])].sort();
    const actorsB = [...(runB.actorIds ?? [])].sort();
    const actorIdsMatch = canonicalJson(actorsA) === canonicalJson(actorsB);
    if (!actorIdsMatch) diffs.push({ field: 'actorIds', a: actorsA, b: actorsB });

    const initDiff = maxPoseDiff(runA.initialPoses, runB.initialPoses);
    const initialPosesMatch = initDiff.keysMatch && initDiff.maxPosErrM <= posTolM && initDiff.maxQuatErr <= quatTol;
    if (!initialPosesMatch) diffs.push({ field: 'initialPoses', ...initDiff });

    const initialContactsMatch = canonicalJson(runA.initialContacts ?? []) === canonicalJson(runB.initialContacts ?? []);
    if (!initialContactsMatch) diffs.push({ field: 'initialContacts', a: runA.initialContacts, b: runB.initialContacts });

    const firstEventMatch = canonicalJson(runA.firstSignificantEvent ?? null) === canonicalJson(runB.firstSignificantEvent ?? null);
    if (!firstEventMatch) diffs.push({ field: 'firstSignificantEvent', a: runA.firstSignificantEvent, b: runB.firstSignificantEvent });

    const kfA = runA.keyframes ?? [];
    const kfB = runB.keyframes ?? [];
    let maxKeyframePosErrM = 0;
    let maxKeyframeQuatErr = 0;
    let keyframesMatch = kfA.length === kfB.length;
    if (!keyframesMatch) {
        diffs.push({ field: 'keyframes.length', a: kfA.length, b: kfB.length });
    } else {
        for (let i = 0; i < kfA.length; i++) {
            const d = maxPoseDiff(kfA[i].poses, kfB[i].poses);
            if (!d.keysMatch || d.maxPosErrM > posTolM || d.maxQuatErr > quatTol) {
                keyframesMatch = false;
                diffs.push({ field: `keyframes[${i}]`, t: kfA[i].t, ...d });
            }
            if (d.maxPosErrM > maxKeyframePosErrM) maxKeyframePosErrM = d.maxPosErrM;
            if (d.maxQuatErr > maxKeyframeQuatErr) maxKeyframeQuatErr = d.maxQuatErr;
        }
    }

    const outcomeMatch = canonicalJson(runA.outcome ?? null) === canonicalJson(runB.outcome ?? null);
    if (!outcomeMatch) diffs.push({ field: 'outcome', a: runA.outcome, b: runB.outcome });

    const eventDigestA = runA.eventDigestSha256 ?? sortedEventsDigest(runA.events ?? []);
    const eventDigestB = runB.eventDigestSha256 ?? sortedEventsDigest(runB.events ?? []);
    const eventDigestMatch = eventDigestA === eventDigestB;
    if (!eventDigestMatch) diffs.push({ field: 'eventDigestSha256', a: eventDigestA, b: eventDigestB });

    const frameDigestMatch = runA.frameDigest === undefined || runB.frameDigest === undefined
        ? true
        : runA.frameDigest === runB.frameDigest;
    if (!frameDigestMatch) diffs.push({ field: 'frameDigest', a: runA.frameDigest, b: runB.frameDigest });

    return {
        ok: actorIdsMatch && initialPosesMatch && initialContactsMatch && firstEventMatch && keyframesMatch && outcomeMatch && eventDigestMatch && frameDigestMatch,
        tolerances: { posTolM, quatTol },
        actorIdsMatch,
        initialPosesMatch,
        maxInitialPosErrM: initDiff.maxPosErrM,
        maxInitialQuatErr: initDiff.maxQuatErr,
        initialContactsMatch,
        firstEventMatch,
        keyframesMatch,
        maxKeyframePosErrM,
        maxKeyframeQuatErr,
        outcomeMatch,
        eventDigestMatch,
        eventDigestA,
        eventDigestB,
        frameDigestMatch,
        diffs,
    };
}

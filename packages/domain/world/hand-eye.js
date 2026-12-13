/**
 * A camera's calibration against an arm (docs/formats.md § a unit's calibration, § a camera): the camera's intrinsics
 * and the hand-eye transform, solved from views of a marker the arm holds, with the residual that says how far to trust
 * them. Eye-to-hand: the camera stands still and the arm moves the marker through its view.
 *
 *   T_bt(i) · Y = X · T_cm(i)        for every view i
 *
 * T_bt(i) is the tool in the arm's base frame (forward kinematics at the view's joints), T_cm(i) the marker in the
 * camera's frame (from the marker's pixels), X the camera in the base frame and Y the marker in the tool frame (both
 * unknown). Two views give A·X = X·B with A = T_bt(j)·T_bt(i)⁻¹ and B = T_cm(j)·T_cm(i)⁻¹, solved in closed form by
 * Park and Martin (1994). The intrinsics start from Zhang's (2000) constraints on each view's homography and the lens's
 * radial terms from his linear least squares; then one Levenberg–Marquardt refinement over the intrinsics (with the
 * lens's distortion), X and Y takes every dot's pixel at once, and its residual is the reprojection error. The residual also states, from the refinement's covariance, how far the camera's position and
 * rotation can be off (three sigma): a reprojection error alone can look small while the pose is not.
 *
 * Frames: metres; a rotation is a row-major 3×3 (sim-robots.js); a pose is { R, t } and maps its own frame into its
 * parent's. The camera's frame is x right, y down, z forward (the pinhole's: u = fx·x'/z + cx, v = fy·y'/z + cy, the
 * pixel's centre at +0.5, as scene-render.js draws). The lens is Brown–Conrady's: (x', y') is the point's normalised
 * (x/z, y/z) bent by the radial terms k1, k2, k3 and the tangential p1, p2 (`distort`; OpenCV's model and order).
 *
 * Pure: no files, no clock, no randomness.
 */
const EPS = 1e-12;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(a[0], a[1], a[2]);
/** 3×3 row-major. */
export const mul3 = (A, B) => { const C = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]; return C; };
export const tr3 = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
export const mv3 = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const column = (R, k) => [R[k], R[3 + k], R[6 + k]];
const fromColumns = (a, b, c) => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];

/** A rotation vector (axis × angle, rad) as a rotation (Rodrigues). */
export function rotationOf(w) {
    const th = norm(w);
    if (th < 1e-15)
        return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1];
    const [x, y, z] = scale(w, 1 / th), c = Math.cos(th), s = Math.sin(th), C = 1 - c;
    return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}
/** A rotation as its rotation vector (rad). */
export function rotvecOf(R) {
    const c = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2)), th = Math.acos(c);
    const v = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
    if (th < 1e-9)
        return scale(v, 0.5);
    if (Math.PI - th < 1e-6) {
        // Near a half turn the antisymmetric part vanishes: the axis is the column of R + I with the largest norm.
        const B = [R[0] + 1, R[1], R[2], R[3], R[4] + 1, R[5], R[6], R[7], R[8] + 1], cols = [0, 1, 2].map(k => column(B, k));
        const a = cols.reduce((m, x) => norm(x) > norm(m) ? x : m);
        return scale(a, th / norm(a));
    }
    return scale(v, th / (2 * Math.sin(th)));
}
/** The angle (rad) between two rotations. */
export const angleBetween = (A, B) => norm(rotvecOf(mul3(tr3(A), B)));
export const compose = (a, b) => ({ R: mul3(a.R, b.R), t: add(mv3(a.R, b.t), a.t) });
export const invert = a => { const Rt = tr3(a.R); return { R: Rt, t: scale(mv3(Rt, a.t), -1) }; };
export const apply = (a, p) => add(mv3(a.R, p), a.t);

/** A symmetric n×n matrix (rows) → { values, vectors (columns, as rows of V) }: cyclic Jacobi. */
export function symmetricEigen(M) {
    const n = M.length, a = M.map(r => [...r]), V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
    for (let sweep = 0; sweep < 100; sweep++) {
        let off = 0;
        for (let p = 0; p < n; p++)
            for (let q = p + 1; q < n; q++)
                off += a[p][q] * a[p][q];
        if (off < 1e-30)
            break;
        for (let p = 0; p < n; p++)
            for (let q = p + 1; q < n; q++) {
                if (Math.abs(a[p][q]) < 1e-300)
                    continue;
                const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
                const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
                for (let k = 0; k < n; k++) {
                    const akp = a[k][p], akq = a[k][q];
                    a[k][p] = c * akp - s * akq;
                    a[k][q] = s * akp + c * akq;
                }
                for (let k = 0; k < n; k++) {
                    const apk = a[p][k], aqk = a[q][k];
                    a[p][k] = c * apk - s * aqk;
                    a[q][k] = s * apk + c * aqk;
                }
                for (let k = 0; k < n; k++) {
                    const vkp = V[k][p], vkq = V[k][q];
                    V[k][p] = c * vkp - s * vkq;
                    V[k][q] = s * vkp + c * vkq;
                }
            }
    }
    return { values: a.map((r, i) => r[i]), vector: k => V.map(r => r[k]) };
}
/** A x = b for a square A (rows), by Gaussian elimination with partial pivoting; throws when A is singular. */
export function solveLinear(A, b) {
    const n = A.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++)
            if (Math.abs(M[r][c]) > Math.abs(M[p][c]))
                p = r;
        if (Math.abs(M[p][c]) < 1e-300)
            throw Error('the system is singular');
        [M[c], M[p]] = [M[p], M[c]];
        for (let r = c + 1; r < n; r++) {
            const f = M[r][c] / M[c][c];
            if (f)
                for (let k = c; k <= n; k++)
                    M[r][k] -= f * M[c][k];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = M[r][n];
        for (let k = r + 1; k < n; k++)
            s -= M[r][k] * x[k];
        x[r] = s / M[r][r];
    }
    return x;
}
/** The nearest rotation to a 3×3 M: M (MᵀM)^-½ (its polar factor). */
export function nearestRotation(M) {
    const S = mul3(tr3(M), M), { values, vector } = symmetricEigen([[S[0], S[1], S[2]], [S[3], S[4], S[5]], [S[6], S[7], S[8]]]);
    let inv = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 3; k++) {
        const v = vector(k), w = 1 / Math.sqrt(Math.max(values[k], EPS));
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                inv[i * 3 + j] += w * v[i] * v[j];
    }
    const R = mul3(M, inv);
    if (R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) + R[2] * (R[3] * R[7] - R[4] * R[6]) < 0)
        throw Error('the nearest orthogonal matrix is a reflection');
    return R;
}

/** The homography (row-major 3×3) that takes each `from` [x, y] to its `to` [u, v]: normalised DLT over ≥ 4 points. */
export function homography(from, to) {
    if (from.length < 4 || from.length !== to.length)
        throw Error('a homography needs at least four point pairs');
    const normaliser = pts => {
        const m = [0, 1].map(k => pts.reduce((s, p) => s + p[k], 0) / pts.length), d = pts.reduce((s, p) => s + Math.hypot(p[0] - m[0], p[1] - m[1]), 0) / pts.length || 1, s = Math.SQRT2 / d;
        return [s, 0, -s * m[0], 0, s, -s * m[1], 0, 0, 1];
    };
    const Ts = normaliser(from), Td = normaliser(to), at = (T, p) => [T[0] * p[0] + T[2], T[4] * p[1] + T[5]];
    const AtA = Array.from({ length: 9 }, () => new Array(9).fill(0));
    for (let i = 0; i < from.length; i++) {
        const [x, y] = at(Ts, from[i]), [u, v] = at(Td, to[i]);
        for (const row of [[-x, -y, -1, 0, 0, 0, u * x, u * y, u], [0, 0, 0, -x, -y, -1, v * x, v * y, v]])
            for (let r = 0; r < 9; r++)
                for (let c = 0; c < 9; c++)
                    AtA[r][c] += row[r] * row[c];
    }
    const { values, vector } = symmetricEigen(AtA);
    const h = vector(values.indexOf(Math.min(...values)));
    const Tdi = [1 / Td[0], 0, -Td[2] / Td[0], 0, 1 / Td[4], -Td[5] / Td[4], 0, 0, 1];
    return mul3(mul3(Tdi, h), Ts);
}
/**
 * The focal lengths the homographies of a plane imply with the principal point at (cx, cy) and no skew (Zhang's two
 * constraints per view: the plane's axes are orthogonal and of one length). → [fx, fy], or null when the views do not
 * hold them (a plane seen face-on in every view).
 */
export function focalFromHomographies(Hs, cx, cy) {
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    for (const H0 of Hs) {
        const H = mul3([1, 0, -cx, 0, 1, -cy, 0, 0, 1], H0), h1 = column(H, 0), h2 = column(H, 1);
        for (const [p, q, r] of [[h1[0] * h2[0], h1[1] * h2[1], -h1[2] * h2[2]], [h1[0] ** 2 - h2[0] ** 2, h1[1] ** 2 - h2[1] ** 2, -(h1[2] ** 2 - h2[2] ** 2)]]) {
            const k = 1 / (Math.hypot(p, q, r) || 1);
            a11 += p * p * k * k; a12 += p * q * k * k; a22 += q * q * k * k; b1 += p * r * k * k; b2 += q * r * k * k;
        }
    }
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-300)
        return null;
    const a = (b1 * a22 - b2 * a12) / det, b = (a11 * b2 - a12 * b1) / det;
    return a > 0 && b > 0 ? [1 / Math.sqrt(a), 1 / Math.sqrt(b)] : null;
}
/** The plane's pose in the camera from its homography and the intrinsics: { R, t } (the plane's z = 0 is the marker's). */
export function poseFromHomography(H, { fx, fy, cx, cy }) {
    const Kinv = [1 / fx, 0, -cx / fx, 0, 1 / fy, -cy / fy, 0, 0, 1], M = mul3(Kinv, H);
    let r1 = column(M, 0), r2 = column(M, 1), t = column(M, 2);
    let l = 2 / (norm(r1) + norm(r2));
    if (t[2] * l < 0)
        l = -l;
    r1 = scale(r1, l); r2 = scale(r2, l); t = scale(t, l);
    return { R: nearestRotation(fromColumns(r1, r2, cross(r1, r2))), t };
}
/**
 * X of A·X = X·B over pairs of motions (Park and Martin 1994): the rotation from Σ β·αᵀ (α, β the motions' rotation
 * vectors), then the translation by least squares over (R_A − I)·t = R·t_B − t_A. `pairs`: [{ A, B }] poses; a pair
 * that turns less than `minAngle` (rad) says nothing of the rotation and is left out of it.
 */
export function parkMartin(pairs, { minAngle = 0.05 } = {}) {
    const turning = pairs.filter(p => norm(rotvecOf(p.A.R)) > minAngle && norm(rotvecOf(p.B.R)) > minAngle);
    if (turning.length < 2)
        throw Error(`hand-eye needs at least two motions that turn: ${turning.length} of ${pairs.length} turn more than ${minAngle} rad`);
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const { A, B } of turning) {
        const a = rotvecOf(A.R), b = rotvecOf(B.R);
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                M[i * 3 + j] += b[i] * a[j];
    }
    const R = tr3(nearestRotation(M));
    const N = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
    for (const { A, B } of pairs) {
        const C = A.R.map((x, k) => x - I3[k]), d = sub(mv3(R, B.t), A.t);
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++)
                N[i][j] += C[0 * 3 + i] * C[0 * 3 + j] + C[1 * 3 + i] * C[1 * 3 + j] + C[2 * 3 + i] * C[2 * 3 + j];
            v[i] += C[0 * 3 + i] * d[0] + C[1 * 3 + i] * d[1] + C[2 * 3 + i] * d[2];
        }
    }
    return { R, t: solveLinear(N, v) };
}
/** The lens's distortion terms (Brown–Conrady, OpenCV's order). An absent term is 0. */
export const DISTORTION = Object.freeze(['k1', 'k2', 'p1', 'p2', 'k3']);
/**
 * A normalised point (x/z, y/z) as the lens bends it: radial 1 + k1·r² + k2·r⁴ + k3·r⁶, tangential p1, p2. → [x', y'].
 */
export function distort({ k1 = 0, k2 = 0, k3 = 0, p1 = 0, p2 = 0 } = {}, x, y) {
    const r2 = x * x + y * y, radial = 1 + r2 * (k1 + r2 * (k2 + r2 * k3)), xy = x * y;
    return [x * radial + 2 * p1 * xy + p2 * (r2 + 2 * x * x), y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * xy];
}
/**
 * The normalised point a bent one (x', y') came from: `distort` undone by Newton's method on its 2×2 Jacobian (a few
 * steps for the terms of a real lens). → [x, y].
 */
export function undistort(lens, xd, yd, { iterations = 20 } = {}) {
    let x = xd, y = yd;
    for (let i = 0; i < iterations; i++) {
        const [fx, fy] = distort(lens, x, y), ex = fx - xd, ey = fy - yd;
        if (Math.abs(ex) + Math.abs(ey) < 1e-14)
            break;
        const h = 1e-7, [ax, ay] = distort(lens, x + h, y), [bx, by] = distort(lens, x, y + h);
        const j11 = (ax - fx) / h, j21 = (ay - fy) / h, j12 = (bx - fx) / h, j22 = (by - fy) / h, det = j11 * j22 - j12 * j21;
        if (!(Math.abs(det) > 1e-12))
            break;
        x -= (j22 * ex - j12 * ey) / det;
        y -= (j11 * ey - j21 * ex) / det;
    }
    return [x, y];
}
/** Where a camera with `intrinsics` (and its lens's distortion, when it has one) sees a point given in its own frame: [u, v], or null behind it. */
export function project(K, p) {
    if (!(p[2] > 1e-9))
        return null;
    const [x, y] = distort(K, p[0] / p[2], p[1] / p[2]);
    return [K.fx * x + K.cx, K.fy * y + K.cy];
}

/**
 * Each dot of a marker found in a picture (RGBA, row by row): the centroid of the pixels of the dot's colour, by
 * chromaticity (a colour's channels over its brightest one, so a dot in shade is still its colour). A channel the
 * colour has full must be at least `hi` of the brightest, one it lacks at most `lo`; a pixel darker than `dark` (of
 * 255) is no colour. → [{ pixel: [u, v] | null, count, edge }] in the marker's dot order; `edge`: the dot touches the
 * picture's border (cut off, so its centroid is not its centre).
 */
export function markerDots({ width, height, data }, dots, { hi = 0.75, lo = 0.3, dark = 40 } = {}) {
    const acc = dots.map(() => ({ su: 0, sv: 0, count: 0, edge: false }));
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2], m = Math.max(r, g, b);
            if (m < dark)
                continue;
            const c = [r / m, g / m, b / m];
            for (let k = 0; k < dots.length; k++) {
                const want = dots[k].color;
                if (want.every((w, j) => w > 0.5 ? c[j] >= hi : c[j] <= lo)) {
                    const a = acc[k];
                    a.su += x + 0.5;
                    a.sv += y + 0.5;
                    a.count++;
                    if (x === 0 || y === 0 || x === width - 1 || y === height - 1)
                        a.edge = true;
                    break;
                }
            }
        }
    return acc.map(a => ({ pixel: a.count ? [a.su / a.count, a.sv / a.count] : null, count: a.count, edge: a.edge }));
}
/**
 * The calibration marker an arm holds: a white plate with four square dots of four colours on its face, each dot's
 * face at the marker frame's z = 0 (the plate just behind it), the face's normal +z. Metres. The colours are none a
 * cell's bodies, its bench or a robot's grey are: each dot is found by its colour alone.
 */
export const CALIBRATION_MARKER = Object.freeze({
    plate: Object.freeze({ hx: 0.05, hy: 0.05, hz: 0.002, color: Object.freeze([0.92, 0.92, 0.9]) }),
    dot: 0.024,
    dots: Object.freeze([
        Object.freeze({ at: Object.freeze([-0.03, -0.03]), color: Object.freeze([0, 1, 1]) }),
        Object.freeze({ at: Object.freeze([0.03, -0.03]), color: Object.freeze([1, 0, 1]) }),
        Object.freeze({ at: Object.freeze([0.03, 0.03]), color: Object.freeze([1, 1, 0]) }),
        Object.freeze({ at: Object.freeze([-0.03, 0.03]), color: Object.freeze([0, 0, 1]) }),
    ]),
});

/**
 * Where a dot is seen: the centroid of its square's picture when it has a `size` (a square's picture is a
 * quadrilateral whose centroid is not its centre's picture: a tilted 24 mm dot at 30 cm moves a tenth of a pixel), else
 * its point's picture.
 */
function seenAt(K, toCamera, pt) {
    if (!pt.size)
        return project(K, apply(toCamera, pt.marker));
    const h = pt.size / 2, q = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => project(K, apply(toCamera, [pt.marker[0] + a, pt.marker[1] + b, pt.marker[2]])));
    if (q.some(p => !p))
        return null;
    let A = 0, cx = 0, cy = 0;
    for (let i = 0; i < 4; i++) {
        const [x0, y0] = q[i], [x1, y1] = q[(i + 1) % 4], c = x0 * y1 - x1 * y0;
        A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    return [cx / (3 * A), cy / (3 * A)];
}
const rmsOf = rs => Math.sqrt(rs.reduce((s, [a, b]) => s + a * a + b * b, 0) / rs.length);
const reprojection = (K, X, Y, view) => {
    const toCamera = compose(invert(X), compose(view.tool, Y)), out = [];
    for (const pt of view.points) {
        const p = seenAt(K, toCamera, pt);
        out.push(p ? [p[0] - pt.pixel[0], p[1] - pt.pixel[1]] : [1e3, 1e3]);
    }
    return out;
};
/** Square n×n matrix inverse by solving each column (throws when singular). */
function inverse(A) {
    const n = A.length, cols = Array.from({ length: n }, (_, k) => solveLinear(A, Array.from({ length: n }, (_, i) => i === k ? 1 : 0)));
    return Array.from({ length: n }, (_, i) => cols.map(c => c[i]));
}

/**
 * Solve a camera against an arm from views of the marker it holds. `views`: [{ tool: { R, t } (the tool in the arm's
 * base frame), points: [{ marker: [x, y, z] (the dot's centre in the marker's frame, on its z = 0), size? (a square
 * dot's side: its pixel is its picture's centroid), pixel: [u, v] }] }] (at least three
 * views, every one with at least four points); `width`, `height`: the picture's; `guess`: { fx, fy } when Zhang's
 * constraints do not hold (the lens the definition declares); `distortion`: the lens's terms the refinement fits
 * (`DISTORTION`, all five by default; [] for a pinhole). A term not fitted is 0.
 * → { intrinsics: { width, height, fx, fy, cx, cy, k1?, k2?, p1?, p2?, k3? }, camera: X, marker: Y, closedForm: { camera, rms_px },
 *     residual: { rms_px, max_px, position_mm, rotation_deg, views, points }, perView: [rms_px] }.
 */
export function solveHandEye(views, { width, height, guess = null, iterations = 200, distortion = DISTORTION } = {}) {
    const terms = DISTORTION.filter(k => distortion.includes(k));
    if (terms.length !== distortion.length)
        throw Error(`a lens's distortion terms are ${DISTORTION.join(', ')}, not ${distortion.filter(k => !DISTORTION.includes(k)).join(', ')}`);
    if (views.length < 3)
        throw Error(`a camera's calibration needs at least three views of the marker, not ${views.length}`);
    for (const [i, v] of views.entries())
        if ((v.points ?? []).length < 4)
            throw Error(`view ${i + 1} sees ${(v.points ?? []).length} of the marker's dots: a view needs four`);
    const Hs = views.map(v => homography(v.points.map(p => [p.marker[0], p.marker[1]]), v.points.map(p => p.pixel)));
    const cx0 = width / 2, cy0 = height / 2, f = focalFromHomographies(Hs, cx0, cy0) ?? (guess ? [guess.fx, guess.fy] : null);
    if (!f)
        throw Error('the views do not fix the focal length (the marker is face-on in every one) and no lens was given');
    const K0 = { fx: f[0], fy: f[1], cx: cx0, cy: cy0 };
    const seen = Hs.map(H => poseFromHomography(H, K0));
    const pairs = [];
    for (let i = 0; i < views.length; i++)
        for (let j = i + 1; j < views.length; j++)
            pairs.push({ A: compose(views[j].tool, invert(views[i].tool)), B: compose(seen[j], invert(seen[i])) });
    const X0 = parkMartin(pairs);
    // Y from every view (T_bt⁻¹ · X · T_cm), averaged: the translations' mean, the rotations' chordal mean.
    const Ys = views.map((v, i) => compose(invert(v.tool), compose(X0, seen[i])));
    const Y0 = { R: nearestRotation(Ys.reduce((s, y) => s.map((x, k) => x + y.R[k]), [0, 0, 0, 0, 0, 0, 0, 0, 0])), t: scale(Ys.reduce((s, y) => add(s, y.t), [0, 0, 0]), 1 / Ys.length) };
    const closedForm = { camera: X0, rms_px: rmsOf(views.flatMap(v => reprojection(K0, X0, Y0, v))) };

    // The radial terms' start (Zhang 2000, § 3.3): with the pinhole's poses, each dot's ideal pixel (u, v) and its
    // seen one (ŭ, v̆) give (u − cx)·r²·k1 + (u − cx)·r⁴·k2 = ŭ − u (and so for v), by linear least squares. Kept only
    // when it lowers the error: a pinhole's poses are biased by the very bend they measure.
    let lens0 = {};
    if (terms.includes('k1')) {
        const two = terms.includes('k2'), N = two ? [[0, 0], [0, 0]] : [[0]], b = two ? [0, 0] : [0];
        for (const v of views) {
            const toCamera = compose(invert(X0), compose(v.tool, Y0));
            for (const pt of v.points) {
                const q = apply(toCamera, pt.marker);
                if (!(q[2] > 1e-9))
                    continue;
                const x = q[0] / q[2], y = q[1] / q[2], r2 = x * x + y * y;
                for (const [d, seen, ideal] of [[K0.fx * x, pt.pixel[0], K0.fx * x + K0.cx], [K0.fy * y, pt.pixel[1], K0.fy * y + K0.cy]]) {
                    const row = two ? [d * r2, d * r2 * r2] : [d * r2];
                    row.forEach((a, i) => { row.forEach((c, j) => { N[i][j] += a * c; }); b[i] += a * (seen - ideal); });
                }
            }
        }
        try {
            const k = solveLinear(N, b), guessLens = { k1: k[0], ...(two ? { k2: k[1] } : {}) };
            if (k.every(Number.isFinite) && rmsOf(views.flatMap(v => reprojection({ ...K0, ...guessLens }, X0, Y0, v))) < closedForm.rms_px)
                lens0 = guessLens;
        }
        catch { /* the views do not fix the radial terms alone: they start at 0 */ }
    }

    // Levenberg–Marquardt over p = [fx, fy, cx, cy, the lens's terms, δX (3), tX (3), δY (3), tY (3)]: each rotation as
    // a turn of its current estimate (R · exp(δ)), folded in after each accepted step, so no rotation is near a
    // parameter's edge.
    const nl = terms.length, rx = 4 + nl;
    let K = { ...K0, ...Object.fromEntries(terms.map(k => [k, lens0[k] ?? 0])) }, X = X0, Y = Y0;
    const at = (p) => ({ K: { fx: p[0], fy: p[1], cx: p[2], cy: p[3], ...Object.fromEntries(terms.map((k, i) => [k, p[4 + i]])) }, X: { R: mul3(X.R, rotationOf(p.slice(rx, rx + 3))), t: p.slice(rx + 3, rx + 6) }, Y: { R: mul3(Y.R, rotationOf(p.slice(rx + 6, rx + 9))), t: p.slice(rx + 9, rx + 12) } });
    const residuals = p => { const s = at(p); return views.flatMap(v => reprojection(s.K, s.X, s.Y, v)).flat(); };
    const params = () => [K.fx, K.fy, K.cx, K.cy, ...terms.map(k => K[k]), 0, 0, 0, ...X.t, 0, 0, 0, ...Y.t];
    const steps = [1e-4, 1e-4, 1e-4, 1e-4, ...terms.map(() => 1e-7), ...new Array(12).fill(1e-7)];
    const jacobian = p => steps.map((h, k) => {
        const a = [...p], b = [...p];
        a[k] += h; b[k] -= h;
        const ra = residuals(a), rb = residuals(b);
        return ra.map((x, i) => (x - rb[i]) / (2 * h));
    });
    const normal = (Jc, r) => {
        const n = Jc.length, JtJ = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => { let s = 0; for (let k = 0; k < r.length; k++) s += Jc[i][k] * Jc[j][k]; return s; }));
        const g = Jc.map(c => c.reduce((s, x, k) => s + x * r[k], 0));
        return { JtJ, g };
    };
    const cost = r => r.reduce((s, x) => s + x * x, 0);
    let lambda = 1e-3, p = params(), r = residuals(p), c = cost(r);
    for (let it = 0; it < iterations; it++) {
        const { JtJ, g } = normal(jacobian(p), r);
        let accepted = false;
        for (let tries = 0; tries < 12 && !accepted; tries++) {
            const A = JtJ.map((row, i) => row.map((x, j) => i === j ? x * (1 + lambda) + 1e-12 : x));
            let d;
            try {
                d = solveLinear(A, g.map(x => -x));
            }
            catch {
                lambda *= 10;
                continue;
            }
            const q = p.map((x, k) => x + d[k]), rq = residuals(q), cq = cost(rq);
            if (cq < c) {
                const s = at(q);
                K = s.K; X = s.X; Y = s.Y;
                const done = (c - cq) / Math.max(c, EPS) < 1e-12;
                p = params(); r = residuals(p); c = cq;
                lambda = Math.max(lambda / 10, 1e-12);
                accepted = true;
                if (done)
                    it = iterations;
            }
            else
                lambda *= 10;
        }
        if (!accepted)
            break;
    }
    // The covariance of the parameters: s² (JᵀJ)⁻¹, s² the residual's variance per degree of freedom.
    const m = r.length, n = p.length, { JtJ } = normal(jacobian(p), r);
    const s2 = c / Math.max(1, m - n);
    let cov = null;
    try {
        cov = inverse(JtJ).map(row => row.map(x => x * s2));
    }
    catch { /* a direction the views do not fix: the bounds are said unknown below */ }
    const bound = from => cov ? 3 * Math.sqrt(Math.max(0, cov[from][from] + cov[from + 1][from + 1] + cov[from + 2][from + 2])) : null;
    const perPoint = views.map(v => reprojection(K, X, Y, v));
    const all = perPoint.flat();
    const rotation = bound(rx);
    return {
        intrinsics: { width, height, ...K },
        camera: X, marker: Y, closedForm,
        residual: { rms_px: rmsOf(all), max_px: Math.max(...all.map(([a, b]) => Math.hypot(a, b))), position_mm: cov ? bound(rx + 3) * 1000 : null, rotation_deg: rotation === null ? null : rotation * 180 / Math.PI, views: views.length, points: all.length },
        perView: perPoint.map(rmsOf),
    };
}

/**
 * A camera's pose ({ R, t }: its frame, x right, y down, z forward, in the parent's) as scene-render.js `cameraOf`
 * takes it: at (mm), look_at a metre along its axis (mm), and up (−y).
 */
export function viewOfPose({ R, t }) {
    const at = scale(t, 1000), forward = column(R, 2), up = scale(column(R, 1), -1);
    return { at, look_at: add(at, scale(forward, 1000)), up };
}
/** The pose of a camera `cameraOf` takes ({ at, look_at, up } in mm): x right, y down, z forward; metres. */
export function poseOfView({ at, look_at, up = [0, 0, 1] }) {
    const f = sub(look_at, at), z = scale(f, 1 / norm(f)), xr = cross(z, up), x = scale(xr, 1 / norm(xr)), y = cross(z, x);
    return { R: fromColumns(x, y, z), t: scale(at, 1 / 1000) };
}

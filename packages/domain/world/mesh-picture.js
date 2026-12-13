/**
 * A triangle mesh as a picture, without a GPU or a canvas: an orthographic view, a depth buffer, and each triangle
 * shaded flat by its angle to a light over the viewer's shoulder. What a headless reader (the host's character_art
 * tool) sees of a 3D document or a mesh file. Pure: no DOM, no network.
 *
 * The mesh is geometry.js's shape: `positions`, 9 numbers a triangle (mm, Z up). The picture is `{ width, height, data }`
 * with RGBA bytes; where no triangle is, alpha is 0.
 */

/** The views: where the eye is, looking at the mesh's centre, and which way is up on the picture. */
export const VIEWS = {
    iso: { eye: [1, -1, 0.8], up: [0, 0, 1] },
    front: { eye: [0, -1, 0], up: [0, 0, 1] },
    back: { eye: [0, 1, 0], up: [0, 0, 1] },
    right: { eye: [1, 0, 0], up: [0, 0, 1] },
    left: { eye: [-1, 0, 0], up: [0, 0, 1] },
    top: { eye: [0, 0, 1], up: [0, 1, 0] },
    bottom: { eye: [0, 0, -1], up: [0, -1, 0] },
};

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The picture of `mesh` from `view` (a name of VIEWS), `width` × `height` pixels, the mesh filling it but a margin. */
export function meshPicture(mesh, { width = 480, height = 360, view = 'iso' } = {}) {
    const v = VIEWS[view];
    if (!v)
        throw Error(`view is one of ${Object.keys(VIEWS).join(', ')}, not ${view}`);
    const p = mesh.positions;
    if (!p?.length || p.length % 9)
        throw Error('a mesh has triangles: 9 numbers each');
    // Camera axes: toward the eye (back), right and up on the picture.
    const back = unit(v.eye), right = unit(cross(v.up, back)), up = cross(back, right);
    const n = p.length / 3, sx = new Float32Array(n), sy = new Float32Array(n), sz = new Float32Array(n);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
        const q = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
        sx[i] = dot(q, right), sy[i] = dot(q, up), sz[i] = dot(q, back);
        x0 = Math.min(x0, sx[i]), x1 = Math.max(x1, sx[i]), y0 = Math.min(y0, sy[i]), y1 = Math.max(y1, sy[i]);
    }
    const margin = 0.06, scale = Math.min((width * (1 - 2 * margin)) / (x1 - x0 || 1), (height * (1 - 2 * margin)) / (y1 - y0 || 1));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    for (let i = 0; i < n; i++) {
        sx[i] = width / 2 + (sx[i] - cx) * scale;
        sy[i] = height / 2 - (sy[i] - cy) * scale; // the picture's rows go down
    }
    const light = unit([back[0] * 0.8 + up[0] * 0.5 - right[0] * 0.35, back[1] * 0.8 + up[1] * 0.5 - right[1] * 0.35, back[2] * 0.8 + up[2] * 0.5 - right[2] * 0.35]);
    const data = new Uint8ClampedArray(width * height * 4);
    const depth = new Float32Array(width * height).fill(-Infinity);
    for (let t = 0; t < n; t += 3) {
        const a = [p[t * 3], p[t * 3 + 1], p[t * 3 + 2]], b = [p[t * 3 + 3], p[t * 3 + 4], p[t * 3 + 5]], c = [p[t * 3 + 6], p[t * 3 + 7], p[t * 3 + 8]];
        let normal = unit(cross(sub(b, a), sub(c, a)));
        if (dot(normal, back) < 0)
            normal = [-normal[0], -normal[1], -normal[2]]; // seen from either side
        const shade = Math.round(255 * (0.18 + 0.82 * Math.max(0, dot(normal, light))));
        const [ax, ay, az, bx, by, bz, qx, qy, qz] = [sx[t], sy[t], sz[t], sx[t + 1], sy[t + 1], sz[t + 1], sx[t + 2], sy[t + 2], sz[t + 2]];
        const area = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
        if (!area)
            continue;
        const minX = Math.max(0, Math.floor(Math.min(ax, bx, qx))), maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, qx)));
        const minY = Math.max(0, Math.floor(Math.min(ay, by, qy))), maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, qy)));
        for (let y = minY; y <= maxY; y++)
            for (let x = minX; x <= maxX; x++) {
                const px = x + 0.5, py = y + 0.5;
                const w0 = ((bx - px) * (qy - py) - (by - py) * (qx - px)) / area;
                const w1 = ((qx - px) * (ay - py) - (qy - py) * (ax - px)) / area;
                const w2 = 1 - w0 - w1;
                if (w0 < 0 || w1 < 0 || w2 < 0)
                    continue;
                const z = w0 * az + w1 * bz + w2 * qz, i = y * width + x;
                if (z <= depth[i])
                    continue;
                depth[i] = z;
                data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = shade;
                data[i * 4 + 3] = 255;
            }
    }
    return { width, height, data };
}

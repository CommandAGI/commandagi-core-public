/**
 * A simulation scene as a picture, with no browser and no WebGL (docs/realtime-agents.md § robots, a scene's camera).
 * The page draws a scene with WebGL; the host has no page, so this is what draws the same scene's frame headless: the
 * triangles sim-mesh.js makes for each body and robot link (including per-link GLB `bodyLooks` via `nodeLooks` for
 * floating humanoids/quadrupeds, and `looks` via `robotLook` for bolted arms), a camera at a point looking at another,
 * and smooth/flat shaded pixels with a depth buffer, dual-light studio shading, optional Blinn-Phong speculars, and
 * optional z-buffer occluded textured display screens. Pure: no DOM, no WebGL, no files and no zlib.
 *
 * Units are the scene renderer's: millimetres, Z up (sim-mesh.js places every mesh in millimetres).
 *
 *   sceneMeshes({ scene, layout, frame, devices?, looks?, bodyLooks?, cache? })
 *     → [{ id, positions, normals, color, material? }]   every body at its pose in the frame, every robot link at its joints'
 *   renderScene(meshes, { at, look_at, up?, fov_deg?, intrinsics? }, { width?, height?, background?, light?, ambient?, fillLight?, smooth?, screens? })
 *     → { width, height, data, depth }                   RGBA, row by row, and each pixel's depth (mm; Infinity where empty)
 *   markerMeshes(marker, { R, t })                       a calibration marker (hand-eye.js) the arm holds, at its pose
 */
import { shapeMesh, placeMesh, robotMeshes } from './sim-mesh.js';
import { robotModel, placement, forward, quatOf, matrixOf } from './sim-robots.js';
import { distort, DISTORTION } from './hand-eye.js';
import { bodyPose } from './sim.js';
const FIXED = b => b.type === 'fixed';
/** A body's colour: its own, else the view's (a fixed body grey, a movable one orange; world-sim.js draws both so). */
const colour = b => b.color ?? (FIXED(b) ? [.42, .45, .43] : [.85, .62, .3]);
const ROBOT_COLOUR = [.78, .8, .84];
const RAD = Math.PI / 180;
/** How near the camera (mm) a triangle is cut. */
const NEAR = 10;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const rotq = ([x, y, z, w], [vx, vy, vz]) => {
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
};

/**
 * The meshes a scene's frame draws, in millimetres, each with its colour: every body of the scene's `bodies` at its
 * pose in the frame (`layout` is the frame's layout, `simLayout(scene)`), and every robot at the angles the frame holds
 * (ids `robot:<id>:<link>:<piece>`, as the view names them).
 *
 * `bodyLooks`: optional `Map<bodyId, [{ local: { positions, normals }, color, material }]>` (from `sim-mesh.js nodeLooks`)
 * for floating robots of bodies (Unitree G1, G1-Dex3, quadrupeds, avatars): draws each body with its real per-link
 * GLB meshes in their own colours and smooth normals instead of its collision hull.
 */
export function sceneMeshes({ scene, layout, frame, devices = {}, looks = {}, bodyLooks = null, cache = new Map() }) {
    const meshes = [];
    for (const body of scene.bodies ?? []) {
        const pose = bodyPose(layout, frame, body.id);
        if (!pose)
            continue;
        const pieces = bodyLooks?.get?.(body.id);
        if (pieces?.length) {
            for (let k = 0; k < pieces.length; k++) {
                const piece = pieces[k];
                const key = `bodylook:${body.id}:${k}`;
                let slot = cache.get(key);
                if (!slot) {
                    slot = { placed: null };
                    cache.set(key, slot);
                }
                if (!pose.fixed || !slot.placed)
                    slot.placed = placeMesh(piece.local, pose.p, pose.q, slot.placed ?? undefined);
                meshes.push({
                    id: `sim:${body.id}:${k}`,
                    positions: slot.placed.positions,
                    normals: slot.placed.normals,
                    color: piece.color ?? colour(body),
                    material: piece.material ?? null,
                });
            }
            continue;
        }
        let local = cache.get(`body:${body.id}`);
        if (!local) {
            local = { shape: shapeMesh(body.shape), placed: null };
            cache.set(`body:${body.id}`, local);
        }
        // A fixed body stands where it stood: placed once.
        if (!pose.fixed || !local.placed)
            local.placed = placeMesh(local.shape, pose.p, pose.q, local.placed ?? undefined);
        meshes.push({ id: `sim:${body.id}`, positions: local.placed.positions, normals: local.placed.normals, color: colour(body), material: body.material ?? null });
    }
    const robots = (scene.robots ?? []).map(r => {
        const model = robotModel(devices[r.device], r.device);
        return { id: r.id, model, look: looks[r.device] ?? null, place: placement(r), order: Object.keys(r.joints).map(n => model.joints.findIndex(j => j.name === n)) };
    });
    meshes.push(...robotMeshes(robots, layout, frame, cache, { forward, quatOf, color: ROBOT_COLOUR }));
    return meshes;
}

/**
 * A camera: at `at` (mm), looking at `look_at` (mm), with `up` (default Z) and a vertical field of view of `fov_deg`.
 * → { at, project(point) → { x, y, z } | null }.
 */
export function cameraOf({ at, look_at, up = [0, 0, 1], fov_deg = 50, intrinsics = null }, width, height) {
    const forwardDir = unit(sub(look_at, at));
    const right = unit(cross(forwardDir, up)), upDir = cross(right, forwardDir);
    const focal = height / 2 / Math.tan(fov_deg * Math.PI / 360);
    const sx = intrinsics ? width / intrinsics.width : 1, sy = intrinsics ? height / intrinsics.height : 1;
    const fx = intrinsics ? intrinsics.fx * sx : focal, fy = intrinsics ? intrinsics.fy * sy : focal;
    const cx = intrinsics ? intrinsics.cx * sx : width / 2, cy = intrinsics ? intrinsics.cy * sy : height / 2;
    const lens = intrinsics && DISTORTION.some(k => intrinsics[k]) ? intrinsics : null;
    return {
        at, look_at, fov_deg, forwardDir,
        depthOf: p => dot(sub(p, at), forwardDir),
        project(p) {
            const d = sub(p, at), z = dot(d, forwardDir);
            if (!(z > 1))
                return null;
            const [x, y] = lens ? distort(lens, dot(d, right) / z, -dot(d, upDir) / z) : [dot(d, right) / z, -dot(d, upDir) / z];
            return { x: cx + x * fx, y: cy + y * fy, z };
        },
    };
}

export function cameraAt({ position_mm = [0, 0, 0], rotation = 0, view = {}, calibration = null } = {}) {
    if (calibration) {
        const { position_mm: p, quaternion } = calibration.extrinsics, R = matrixOf(quaternion), i = calibration.intrinsics;
        const forward = [R[2], R[5], R[8]], up = [-R[1], -R[4], -R[7]];
        return { at: [...p], look_at: p.map((v, k) => v + forward[k] * 1000), up, fov_deg: 2 * Math.atan(i.height / 2 / i.fy) / RAD, intrinsics: { ...i } };
    }
    const at = position_mm.map(Number), yaw = Number(rotation) + (Number(view.yaw_deg) || 0) * RAD,
        pitch = (view.pitch_deg ?? -30) * RAD, dir = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
    return { at, look_at: at.map((v, i) => v + dir[i] * 1000), up: [0, 0, 1], fov_deg: view.fov_deg ?? 60 };
}

export const CAMERA_MAX = Object.freeze({ width: 640, height: 480, hz: 15 });

export function channelCamera({ position = [0, 0, 0], rotation = 0 } = {}, channel = {}, calibration = null) {
    const view = channel.view ?? {}, clamp = (v, lo, max, fallback) => Math.min(max, Math.max(lo, Math.round(Number(v) || fallback)));
    return { camera: cameraAt({ position_mm: position, rotation, view, calibration }), width: clamp(view.width, 16, CAMERA_MAX.width, 320), height: clamp(view.height, 16, CAMERA_MAX.height, 240), hz: Math.min(CAMERA_MAX.hz, Math.max(1, Number(view.hz) || 5)) };
}

/**
 * Draw a perspective-correct, z-buffer occluded textured screen quad (e.g., live OS monitor framebuffer)
 * with realistic directional glare, optional glass smudges, and viewing-angle LCD contrast falloff.
 */
function drawScreenQuad(data, depth, width, height, view, scr) {
    const { pose, hw, hh, frontY = -0.012, rgb, screenW, screenH, glare = 0.12, smudge = 0.05 } = scr;
    if (!pose || !rgb || !screenW || !screenH)
        return;
    const { p, q } = pose;
    const toWorldMm = (lx, ly, lz) => {
        const r = rotq(q, [lx, ly, lz]);
        return [(p[0] + r[0]) * 1000, (p[1] + r[1]) * 1000, (p[2] + r[2]) * 1000];
    };
    const TL = toWorldMm(-hw, frontY, hh), TR = toWorldMm(hw, frontY, hh);
    const BR = toWorldMm(hw, frontY, -hh), BL = toWorldMm(-hw, frontY, -hh);
    const pTL = view.project(TL), pTR = view.project(TR), pBR = view.project(BR), pBL = view.project(BL);
    if (!pTL || !pTR || !pBR || !pBL)
        return;

    const screenNormal = rotq(q, [0, -1, 0]);
    const camTo = [p[0] * 1000 - view.at[0], p[1] * 1000 - view.at[1], p[2] * 1000 - view.at[2]];
    const cl = Math.hypot(...camTo) || 1;
    const viewCos = Math.max(0.15, Math.min(1, -(screenNormal[0] * camTo[0] + screenNormal[1] * camTo[1] + screenNormal[2] * camTo[2]) / cl));
    const angleGain = 0.80 + 0.20 * Math.sqrt(viewCos);

    const drawTri = (A, uA, vA, B, uB, vB, C, uC, vC) => {
        const edge = (a, b, x, y) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
        const area = edge(A, B, C.x, C.y);
        if (!(Math.abs(area) > 1e-6))
            return;
        const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), x1 = Math.min(width - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
        const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), y1 = Math.min(height - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
        const invAz = 1 / A.z, invBz = 1 / B.z, invCz = 1 / C.z;
        const uAz = uA * invAz, uBz = uB * invBz, uCz = uC * invCz;
        const vAz = vA * invAz, vBz = vB * invBz, vCz = vC * invCz;
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
                const cx = x + .5, cy = y + .5;
                const w0 = edge(B, C, cx, cy) / area, w1 = edge(C, A, cx, cy) / area, w2 = 1 - w0 - w1;
                if (w0 < 0 || w1 < 0 || w2 < 0)
                    continue;
                const iw = w0 * invAz + w1 * invBz + w2 * invCz;
                if (!(iw > 0))
                    continue;
                const z = 1 / iw, idx = y * width + x;
                if (!(z < depth[idx] + 3.5))
                    continue;
                depth[idx] = z;
                const u = Math.max(0, Math.min(0.9999, (w0 * uAz + w1 * uBz + w2 * uCz) * z));
                const v = Math.max(0, Math.min(0.9999, (w0 * vAz + w1 * vBz + w2 * vCz) * z));
                const fx = u * (screenW - 1), fy = v * (screenH - 1);
                const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
                const ix1 = Math.min(screenW - 1, ix + 1), iy1 = Math.min(screenH - 1, iy + 1);
                const o00 = (iy * screenW + ix) * 3, o10 = (iy * screenW + ix1) * 3;
                const o01 = (iy1 * screenW + ix) * 3, o11 = (iy1 * screenW + ix1) * 3;
                let r = ((1 - tx) * (1 - ty) * rgb[o00] + tx * (1 - ty) * rgb[o10] + (1 - tx) * ty * rgb[o01] + tx * ty * rgb[o11]) * angleGain;
                let g = ((1 - tx) * (1 - ty) * rgb[o00 + 1] + tx * (1 - ty) * rgb[o10 + 1] + (1 - tx) * ty * rgb[o01 + 1] + tx * ty * rgb[o11 + 1]) * angleGain;
                let b = ((1 - tx) * (1 - ty) * rgb[o00 + 2] + tx * (1 - ty) * rgb[o10 + 2] + (1 - tx) * ty * rgb[o01 + 2] + tx * ty * rgb[o11 + 2]) * angleGain;
                if (glare > 0) {
                    const diag = u * 0.82 - v * 0.58 - 0.14;
                    const gl = (Math.exp(-diag * diag * 18) + 0.05 * (1 - viewCos)) * glare * 255;
                    r += gl * 1.02; g += gl; b += gl * 0.96;
                }
                if (smudge > 0) {
                    const d1 = Math.hypot((u - 0.72) * 1.6, v - 0.36);
                    const sm = Math.exp(-d1 * d1 * 90) * smudge * 0.6;
                    if (sm > 0.002) {
                        r = r * (1 - sm) + 185 * sm; g = g * (1 - sm) + 182 * sm; b = b * (1 - sm) + 175 * sm;
                    }
                }
                const o = idx * 4;
                data[o] = r > 255 ? 255 : r < 0 ? 0 : r;
                data[o + 1] = g > 255 ? 255 : g < 0 ? 0 : g;
                data[o + 2] = b > 255 ? 255 : b < 0 ? 0 : b;
                data[o + 3] = 255;
            }
    };
    drawTri(pTL, 0, 0, pTR, 1, 0, pBR, 1, 1);
    drawTri(pTL, 0, 0, pBR, 1, 1, pBL, 0, 1);
}

/**
 * The meshes as pixels from a camera: one depth buffer over all of them, with smooth per-vertex shading (when
 * `smooth` is enabled and `mesh.normals` are present), optional secondary studio fill light + Blinn-Phong specular
 * highlight, and optional z-buffer occluded textured display screens (`screens`).
 */
export function renderScene(meshes, camera, {
    width = 640, height = 480, background = [.13, .15, .18],
    light = [.4, .6, .8], ambient = .35, clip = false,
    smooth = false, fillLight = null, screens = null,
} = {}) {
    const view = cameraOf(camera, width, height), L = unit(light);
    const F = fillLight ? unit(fillLight) : null;
    const V = unit(sub(view.at, view.look_at)); // approximate view dir for fast Blinn-Phong specular
    const H = unit([L[0] + V[0], L[1] + V[1], L[2] + V[2]]);
    const data = new Uint8Array(width * height * 4), depth = new Float64Array(width * height).fill(Infinity);
    for (let i = 0; i < width * height; i++) {
        data[i * 4] = background[0] * 255;
        data[i * 4 + 1] = background[1] * 255;
        data[i * 4 + 2] = background[2] * 255;
        data[i * 4 + 3] = 255;
    }
    const shadeNormal = (n, mat) => {
        const key = Math.abs(dot(n, L));
        let s = ambient + (1 - ambient) * key;
        if (F)
            s += 0.18 * Math.max(0, dot(n, F));
        let spec = 0;
        if (smooth) {
            const rough = mat?.roughness ?? 0.55;
            const metal = mat?.metallic ?? 0.08;
            const shininess = Math.max(6, Math.round((1 - rough) * 48));
            const ndh = Math.max(0, Math.abs(dot(n, H)));
            spec = Math.pow(ndh, shininess) * (0.12 + 0.38 * metal + 0.22 * (1 - rough));
        }
        return [s, spec];
    };

    // Opaque depth first, then blend translucent surfaces. Depth continues
    // to represent the nearest pane for subsequent overlays and sensors.
    const solid = mesh => !(mesh.material?.opacity < 1);
    for (const mesh of [...meshes.filter(solid), ...meshes.filter(m => !solid(m))]) {
        const p = mesh.positions, nm = smooth ? mesh.normals : null, c = mesh.color ?? [.7, .7, .7], mat = mesh.material ?? null;
        for (let t = 0; t + 8 < p.length; t += 9) {
            const tint = mesh.colors?.length===p.length ? mesh.colors.subarray(t,t+3) : c;
            const P0 = [p[t], p[t + 1], p[t + 2]], P1 = [p[t + 3], p[t + 4], p[t + 5]], P2 = [p[t + 6], p[t + 7], p[t + 8]];
            const fn = unit(cross(sub(P1, P0), sub(P2, P0)));
            const N0 = nm ? [nm[t], nm[t + 1], nm[t + 2]] : fn;
            const N1 = nm ? [nm[t + 3], nm[t + 4], nm[t + 5]] : fn;
            const N2 = nm ? [nm[t + 6], nm[t + 7], nm[t + 8]] : fn;
            const d = [P0, P1, P2].map(view.depthOf);
            if (d.every(z => z >= NEAR)) {
                drawTriangle(view.project(P0), view.project(P1), view.project(P2), N0, N1, N2, tint, mat);
                continue;
            }
            if (d.every(z => z < NEAR) || !clip)
                continue;
            const poly = [], polyN = [], Vv = [P0, P1, P2], Nv = [N0, N1, N2];
            for (let i = 0; i < 3; i++) {
                const a = Vv[i], b = Vv[(i + 1) % 3], na = Nv[i], nb = Nv[(i + 1) % 3], da = d[i], db = d[(i + 1) % 3];
                if (da >= NEAR) { poly.push(a); polyN.push(na); }
                if ((da >= NEAR) !== (db >= NEAR)) {
                    const u = (NEAR - da) / (db - da);
                    poly.push(a.map((v, k) => v + (b[k] - v) * u));
                    polyN.push(unit(na.map((v, k) => v + (nb[k] - v) * u)));
                }
            }
            for (let i = 1; i + 1 < poly.length; i++)
                drawTriangle(view.project(poly[0]), view.project(poly[i]), view.project(poly[i + 1]), polyN[0], polyN[i], polyN[i + 1], tint, mat);
        }
    }

    function drawTriangle(A, B, C, nA, nB, nC, c, mat) {
        if (!A || !B || !C)
            return;
        const edge = (a, b, x, y) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
        const area = edge(A, B, C.x, C.y);
        if (!(Math.abs(area) > 1e-9))
            return;
        const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), x1 = Math.min(width - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
        const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), y1 = Math.min(height - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
        const [sA, spA] = shadeNormal(nA, mat);
        const [sB, spB] = smooth ? shadeNormal(nB, mat) : [sA, spA];
        const [sC, spC] = smooth ? shadeNormal(nC, mat) : [sA, spA];
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
                const cx = x + .5, cy = y + .5;
                const w0 = edge(B, C, cx, cy) / area, w1 = edge(C, A, cx, cy) / area, w2 = 1 - w0 - w1;
                if (w0 < 0 || w1 < 0 || w2 < 0)
                    continue;
                const iw = w0 / A.z + w1 / B.z + w2 / C.z;
                if (!(iw > 0))
                    continue;
                const z = 1 / iw, i = y * width + x;
                if (!(z < depth[i]))
                    continue;
                depth[i] = z;
                const shade = smooth ? (w0 * sA + w1 * sB + w2 * sC) : sA;
                const spec = smooth ? (w0 * spA + w1 * spB + w2 * spC) * 255 : 0;
                const r = c[0] * shade * 255 + spec;
                const g = c[1] * shade * 255 + spec;
                const b = c[2] * shade * 255 + spec;
                const a = mat?.opacity ?? 1;
                data[i*4] = a*Math.min(255,r)+(1-a)*data[i*4];
                data[i*4+1] = a*Math.min(255,g)+(1-a)*data[i*4+1];
                data[i*4+2] = a*Math.min(255,b)+(1-a)*data[i*4+2];
            }
    }

    if (screens?.length) {
        for (const scr of screens)
            drawScreenQuad(data, depth, width, height, view, scr);
    }
    return { width, height, data, depth };
}

export function markerMeshes(marker, { R, t }) {
    const q = quatOf(R), at = local => [0, 1, 2].map(i => t[i] + R[i * 3] * local[0] + R[i * 3 + 1] * local[1] + R[i * 3 + 2] * local[2]);
    const THIN = 0.00005, p = marker.plate;
    const pieces = [{ id: 'marker:plate', shape: { type: 'box', hx: p.hx, hy: p.hy, hz: p.hz }, centre: [0, 0, -2 * THIN - p.hz], color: p.color },
        ...marker.dots.map((d, k) => ({ id: `marker:dot:${k}`, shape: { type: 'box', hx: marker.dot / 2, hy: marker.dot / 2, hz: THIN }, centre: [d.at[0], d.at[1], -THIN], color: d.color }))];
    return pieces.map(x => {
        const m = placeMesh(shapeMesh(x.shape), at(x.centre), q);
        return { id: x.id, positions: m.positions, normals: m.normals, color: [...x.color] };
    });
}

/**
 * A simulation scene as a picture, with no browser and no WebGL (docs/realtime-agents.md § robots, a scene's camera).
 * The page draws a scene with WebGL; the host has no page, so this is what draws the same scene's frame headless: the
 * triangles sim-mesh.js makes for each body and robot link (a robot's own per-link model where its definition binds one,
 * as the page draws it), a camera at a point looking at another, and flat-shaded pixels with a depth buffer. Pure: no DOM, no WebGL, no files and no zlib. The caller turns the picture into a PNG
 * (`screen-frames.js` encodePng, as a computer's screenshot does).
 *
 * Units are the scene renderer's: millimetres, Z up (sim-mesh.js places every mesh in millimetres).
 *
 *   sceneMeshes({ scene, layout, frame, devices?, looks?, cache? })
 *     → [{ id, positions, normals, color }]   every body at its pose in the frame, every robot link at its joints'
 *   renderScene(meshes, { at, look_at, up?, fov_deg?, intrinsics? }, { width?, height?, background?, light?, ambient? })
 *     → { width, height, data, depth }         RGBA, row by row (the image shape screen-frames.js takes), and each
 *                                              pixel's distance along the camera's axis (mm; Infinity where nothing is)
 *   markerMeshes(marker, { R, t })            a calibration marker (hand-eye.js) the arm holds, at its pose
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
/**
 * The meshes a scene's frame draws, in millimetres, each with its colour: every body of the scene's `bodies` at its
 * pose in the frame (`layout` is the frame's layout, `simLayout(scene)`), and every robot at the angles the frame holds
 * (ids `robot:<id>:<link>:<piece>`, as the view names them). `devices` is { <the ref the scene writes>: the definition
 * it names }; `looks` is { <ref>: its robotLook | null } (adapters/sim-devices.js robotLooks reads the definition's
 * model: this module reads no file). A robot with a look is drawn as its model's nodes in their own colours, as the
 * page draws it; one without is drawn as its links' collision hulls in one grey. `cache` keeps a body's local shape
 * and a robot's local pieces between frames.
 */
export function sceneMeshes({ scene, layout, frame, devices = {}, looks = {}, cache = new Map() }) {
    const meshes = [];
    for (const body of scene.bodies ?? []) {
        const pose = bodyPose(layout, frame, body.id);
        if (!pose)
            continue;
        let local = cache.get(`body:${body.id}`);
        if (!local) {
            local = { shape: shapeMesh(body.shape), placed: null };
            cache.set(`body:${body.id}`, local);
        }
        // A fixed body stands where it stood: placed once.
        if (!pose.fixed || !local.placed)
            local.placed = placeMesh(local.shape, pose.p, pose.q, local.placed ?? undefined);
        meshes.push({ id: `sim:${body.id}`, positions: local.placed.positions, normals: local.placed.normals, color: colour(body) });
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
 * → { at, project(point) → { x, y, z } | null }: the point in pixels and its depth from the camera in mm, or null when
 * it is behind the camera (or closer than a millimetre: a picture of what is in front of it, nothing of what is not).
 */
export function cameraOf({ at, look_at, up = [0, 0, 1], fov_deg = 50, intrinsics = null }, width, height) {
    const forwardDir = unit(sub(look_at, at));
    const right = unit(cross(forwardDir, up)), upDir = cross(right, forwardDir);
    // A calibrated lens (`intrinsics`, in its own picture's pixels) is scaled to this picture, and bends each point by
    // its distortion (hand-eye.js `distort`: the terms are of the normalised point, so they need no scaling); else the
    // ideal pinhole of `fov_deg`, centred. A triangle is bent at its corners only: its edges stay straight.
    const focal = height / 2 / Math.tan(fov_deg * Math.PI / 360);
    const sx = intrinsics ? width / intrinsics.width : 1, sy = intrinsics ? height / intrinsics.height : 1;
    const fx = intrinsics ? intrinsics.fx * sx : focal, fy = intrinsics ? intrinsics.fy * sy : focal;
    const cx = intrinsics ? intrinsics.cx * sx : width / 2, cy = intrinsics ? intrinsics.cy * sy : height / 2;
    const lens = intrinsics && DISTORTION.some(k => intrinsics[k]) ? intrinsics : null;
    return {
        at, look_at, fov_deg,
        /** A point's distance along the camera's axis (mm). */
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
/**
 * A camera unit's viewpoint: where it stands in the world is its `position_mm` and its `rotation` about z, and its
 * lens is `view` — `pitch_deg` below the horizon (a bench camera looks down 30 degrees by default), `yaw_deg` added
 * to the unit's own rotation, and `fov_deg` 60. → the camera `cameraOf` takes, looking 1 m out along its lens.
 * `calibration`: the unit's measured camera (calibration.js calibratedCamera: `<camera>` of its .calibration.tsx).
 * Then the camera is where it was measured, not where the world places it: its extrinsics (the camera's frame in the
 * world: x right, y down, z forward) and its intrinsics (fx, fy, cx, cy of its picture, and its lens's distortion
 * k1, k2, k3, p1, p2 when it was measured: cameraOf bends every point it projects by them).
 */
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
/** One camera frame is this big at most, whatever the channel asks for: a picture is for an agent to see, not a film. */
export const CAMERA_MAX = Object.freeze({ width: 640, height: 480, hz: 15 });
/**
 * A camera unit's `video` channel as the frames a simulator draws of it: the unit's placement in the world
 * (millimetres, turned about z by `rotation`) as the mount, the channel's `view` as the lens and the picture's size
 * (320 x 240 by default, CAMERA_MAX at most) and rate (`hz`, 5 by default, 1 to 15). `calibration`: the unit's measured
 * camera for this channel (cameraAt), or null. → { camera, width, height, hz }.
 */
export function channelCamera({ position = [0, 0, 0], rotation = 0 } = {}, channel = {}, calibration = null) {
    const view = channel.view ?? {}, clamp = (v, lo, max, fallback) => Math.min(max, Math.max(lo, Math.round(Number(v) || fallback)));
    return { camera: cameraAt({ position_mm: position, rotation, view, calibration }), width: clamp(view.width, 16, CAMERA_MAX.width, 320), height: clamp(view.height, 16, CAMERA_MAX.height, 240), hz: Math.min(CAMERA_MAX.hz, Math.max(1, Number(view.hz) || 5)) };
}
/**
 * The meshes as pixels from a camera: one depth buffer over all of them, so a body behind another is not drawn over
 * it. Each triangle is flat-shaded by one directional light (`light`, toward the light; `ambient` is the darkest a
 * face turned away from it gets). A triangle with a vertex behind the camera is left out, unless `clip`: then it is
 * cut 10 mm in front of the camera and its part in front is drawn (a floor under a robot's head camera; a bench
 * camera's scene is all in front of it, and its golden frames are drawn without).
 */
export function renderScene(meshes, camera, { width = 640, height = 480, background = [.13, .15, .18], light = [.4, .6, .8], ambient = .35, clip = false } = {}) {
    const view = cameraOf(camera, width, height), L = unit(light);
    const data = new Uint8Array(width * height * 4), depth = new Float64Array(width * height).fill(Infinity);
    for (let i = 0; i < width * height; i++) {
        data[i * 4] = background[0] * 255;
        data[i * 4 + 1] = background[1] * 255;
        data[i * 4 + 2] = background[2] * 255;
        data[i * 4 + 3] = 255;
    }
    for (const mesh of meshes) {
        const p = mesh.positions, c = mesh.color ?? [.7, .7, .7];
        for (let t = 0; t + 8 < p.length; t += 9) {
            const P0 = [p[t], p[t + 1], p[t + 2]], P1 = [p[t + 3], p[t + 4], p[t + 5]], P2 = [p[t + 6], p[t + 7], p[t + 8]];
            const n = unit(cross(sub(P1, P0), sub(P2, P0)));
            const d = [P0, P1, P2].map(view.depthOf);
            if (d.every(z => z >= NEAR)) {
                drawTriangle(view.project(P0), view.project(P1), view.project(P2), n, c);
                continue;
            }
            if (d.every(z => z < NEAR) || !clip)
                continue;
            // The triangle cut by the near plane: the polygon of its part in front, drawn as a fan.
            const poly = [], V = [P0, P1, P2];
            for (let i = 0; i < 3; i++) {
                const a = V[i], b = V[(i + 1) % 3], da = d[i], db = d[(i + 1) % 3];
                if (da >= NEAR)
                    poly.push(a);
                if ((da >= NEAR) !== (db >= NEAR)) {
                    const u = (NEAR - da) / (db - da);
                    poly.push(a.map((v, k) => v + (b[k] - v) * u));
                }
            }
            for (let i = 1; i + 1 < poly.length; i++)
                drawTriangle(view.project(poly[0]), view.project(poly[i]), view.project(poly[i + 1]), n, c);
        }
    }
    function drawTriangle(A, B, C, n, c) {
        {
            if (!A || !B || !C)
                return;
            // |dot|: a hull's inward faces are lit as its outward ones, so the inside of a link is never black.
            const shade = ambient + (1 - ambient) * Math.abs(dot(n, L));
            const edge = (a, b, x, y) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
            const area = edge(A, B, C.x, C.y);
            if (!(Math.abs(area) > 1e-9))
                return;
            const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), x1 = Math.min(width - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
            const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), y1 = Math.min(height - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
            for (let y = y0; y <= y1; y++)
                for (let x = x0; x <= x1; x++) {
                    const cx = x + .5, cy = y + .5;
                    const w0 = edge(B, C, cx, cy) / area, w1 = edge(C, A, cx, cy) / area, w2 = 1 - w0 - w1;
                    if (w0 < 0 || w1 < 0 || w2 < 0)
                        continue;
                    // Depth is linear in 1/z across a perspective triangle: interpolate that, never z itself.
                    const iw = w0 / A.z + w1 / B.z + w2 / C.z;
                    if (!(iw > 0))
                        continue;
                    const z = 1 / iw, i = y * width + x;
                    if (!(z < depth[i]))
                        continue;
                    depth[i] = z;
                    data[i * 4] = c[0] * shade * 255;
                    data[i * 4 + 1] = c[1] * shade * 255;
                    data[i * 4 + 2] = c[2] * shade * 255;
                }
        }
    }
    return { width, height, data, depth };
}
/**
 * A calibration marker (hand-eye.js CALIBRATION_MARKER) as meshes in millimetres, at `pose` ({ R (row-major), t (m) }:
 * the marker's frame in the world): its plate just behind its face, and each dot a square a tenth of a millimetre
 * thick, its face at the marker's z = 0. Ids `marker:plate`, `marker:dot:<k>`.
 */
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

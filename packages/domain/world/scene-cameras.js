/**
 * A design's cameras drawn in a view (docs/realtime-agents.md § robots, a camera in the arm cell): where each
 * camera stands, the field of view its frames cover, and the point it is aimed at, so a person writing the numbers in
 * the world file sees the camera and what it covers. The camera is scene-render.js `cameraAt`'s, the one the host
 * renders its frames through, so the frustum drawn is the picture it takes.
 *
 *   cameraMarks({ id, at, look_at, up?, fov_deg?, aspect? }, { depth?, cross? })
 *     → [{ id: `camera:<id>:view`, … }, { id: `camera:<id>:aim`, … }]   millimetres, a view's overlay
 *   unitCameraMarks(units, defOf, options)
 *     → the marks of every unit whose definition declares a `video` channel: in a design that channel's
 *       frames are the world's scene, from where the unit stands (drivers.js camera-sim)
 *   cameraMarkOf(id), cameraDragPlane(part, camera, eye, { vertical }), cameraDrag({ unit, channel, part, start, target, … })
 *     → a mark moved by pointer: which camera it is, the plane the drag moves on, and the unit's fields the drag
 *       writes (`position`, `rotation`, its channel's `view`), which a view writes back into world.tsx
 *
 * A camera is not a body: these meshes are a view's marks, never a scene's, so no frame a camera records holds them.
 */
import { cameraAt } from './scene-render.js';
import { channelsOf } from './streams.js';
const RAD = Math.PI / 180;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
/** The colour a camera is drawn in: not a body's and not a tool's, so it is read as the thing that sees. */
export const CAMERA_COLOUR = [.25, .82, .7];
/**
 * Segments as one line mark, named `id`: each pair of points is one edge, drawn one pixel wide on screen whatever the
 * zoom (scene.js `lines`), so a camera never reads as a solid object with real thickness. One mark is one upload.
 */
const lineMark = (segments, id) => {
    const positions = new Float32Array(segments.length * 6), normals = new Float32Array(segments.length * 6);
    segments.forEach(([a, b], i) => { positions.set([...a, ...b], i * 6); normals.set([0, 0, 1, 0, 0, 1], i * 6); });
    return { id, positions, normals, color: CAMERA_COLOUR, glow: CAMERA_COLOUR.map(c => c * .6), material: { name: 'plastic-light' }, marker: true, lines: true };
};
/**
 * Nowhere, and what it covers: the four edges from the lens to the far face `depth` mm along its aim and that face's
 * own four edges, as tall as `fov_deg` (the picture's vertical field of view) makes them and as wide as its aspect; then
 * a cross at `look_at`, so a person sees where the picture is centred. Every point is in millimetres, the view's.
 */
export function cameraMarks(camera, { depth = 300, cross: crossSize = 60 } = {}) {
    if (!camera?.at || !camera.look_at)
        return [];
    const at = camera.at.map(Number), aim = camera.look_at.map(Number), forward = unit(sub(aim, at)),
        up = unit(camera.up ?? [0, 0, 1]), right = unit(cross(forward, up)), top = cross(right, forward);
    const point = (d, x, y) => [at[0] + forward[0] * d + right[0] * x + top[0] * y, at[1] + forward[1] * d + right[1] * x + top[1] * y, at[2] + forward[2] * d + right[2] * x + top[2] * y];
    const h = depth * Math.tan((camera.fov_deg ?? 50) * RAD / 2), w = h * (camera.aspect ?? 4 / 3);
    const far = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => point(depth, x, y));
    const view = far.map(p => [at, p]);
    far.forEach((p, i) => view.push([p, far[(i + 1) % 4]]));
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    return [
        lineMark(view, `camera:${camera.id}:view`),
        // The point it is aimed at: a cross, three segments through it.
        lineMark(axes.map(ax => [aim.map((v, i) => v - ax[i] * crossSize / 2), aim.map((v, i) => v + ax[i] * crossSize / 2)]), `camera:${camera.id}:aim`),
    ];
}
/**
 * The cameras among a world's units, drawn: each unit whose definition declares a `video` channel is one, its mount
 * the unit's placement in the world (millimetres, turned about z by `rotation`) and its lens the channel's `view`, the
 * same `cameraAt` the host renders its frames from. `defOf(deviceAddress)` → the unit's definition, or null.
 */
export function unitCameraMarks(units = [], defOf = () => null, options = {}) {
    return unitCameras(units, defOf).flatMap(c => cameraMarks(c.camera, options));
}
/**
 * The cameras among a world's units, as unitCameraMarks finds them: [{ unit, channel, camera }]. `channel` is the
 * `video` channel with the unit's own `channels` override merged over the definition's (streams.js channelsOf);
 * `camera` is cameraAt's, with the picture's `aspect` and the unit's uid as its `id`.
 */
export function unitCameras(units = [], defOf = () => null) {
    const out = [];
    for (const u of units) {
        let channels;
        try {
            channels = channelsOf(defOf(u.deviceAddress), u);
        }
        catch {
            continue;
        }
        for (const c of channels) {
            if (c.format !== 'video')
                continue;
            const view = c.view ?? {};
            out.push({ unit: u, channel: c, camera: { id: u.uid, ...cameraAt({ position_mm: u.position ?? [0, 0, 0], rotation: u.rotation ?? 0, view }), aspect: (Number(view.width) || 320) / (Number(view.height) || 240) } });
        }
    }
    return out;
}
/** Which camera a mark is: `camera:<uid>:view` → { uid, part: 'view' }, `camera:<uid>:aim` → { uid, part: 'aim' }; else null. */
export function cameraMarkOf(id) {
    const m = /^camera:(.+):(view|aim)$/.exec(String(id ?? ''));
    return m ? { uid: m[1], part: m[2] } : null;
}
/**
 * How far a drag of a camera's mark snaps: its place to `mm` millimetres and its aim to `deg` degrees; with Alt held
 * (`fine`) to `fine_mm` and `fine_deg`. A unit's place is millimetres and the unit card shows its rotation in whole
 * degrees, so a snapped drag writes numbers that read as the card shows them.
 */
export const CAMERA_SNAP = Object.freeze({ mm: 10, deg: 5, fine_mm: 1, fine_deg: 1 });
const snapTo = (v, step) => Math.round(v / step) * step;
/**
 * The plane a drag of a camera's mark moves on, seen from `eye` (the view's eye, mm). The camera itself (`view`)
 * moves on the level plane at its height, or with `vertical` (Ctrl or Cmd held) up and down on the upright plane that
 * faces the eye. The aim cross (`aim`) moves on the plane through it that faces the eye, so one drag turns the camera
 * and tips it. `camera` is unitCameras' camera. → { point, normal }.
 */
export function cameraDragPlane(part, camera, eye, { vertical = false } = {}) {
    if (part === 'aim')
        return { point: camera.look_at, normal: unit(sub(camera.look_at, eye)) };
    if (!vertical)
        return { point: camera.at, normal: [0, 0, 1] };
    const d = sub(camera.at, eye);
    return { point: camera.at, normal: Math.hypot(d[0], d[1]) > 1e-6 ? unit([d[0], d[1], 0]) : [1, 0, 0] };
}
/**
 * What a drag of a camera's mark writes into its unit: the fields that change, as world-sets.js `patchUnit` takes
 * them (`position`, `rotation`, `channels`), or null when nothing changes.
 *   unit      the unit as the world places it ({ uid, position, rotation, channels? })
 *   channel   its `video` channel as unitCameras gives it (the unit's override merged)
 *   part      'view': the camera moves by `target - start`, its aim kept; 'aim': the lens turns to look at `target`
 *             (the unit's `rotation` takes the turn about z, the channel's `view.pitch_deg` the tip)
 *   start     where the press met the drag's plane (mm); `target` where the pointer meets it now (mm)
 *   vertical  the camera moves up and down only (its x and y kept)
 *   fine      Alt held: CAMERA_SNAP's fine steps
 * A tip is the unit's own override of its channel's `view`. A unit's channel override replaces the whole `view`
 * (streams.js channelsOf), so the override is the lens as it is with the new `pitch_deg`, between -89 and 89 degrees.
 */
export function cameraDrag({ unit: u, channel, part, start, target, vertical = false, fine = false, snap = CAMERA_SNAP }) {
    const mm = fine ? snap.fine_mm : snap.mm, deg = fine ? snap.fine_deg : snap.deg;
    const position = (u.position ?? [0, 0, 0]).map(Number), view = channel.view ?? {};
    if (part === 'view') {
        const d = sub(target, start), next = vertical ? [position[0], position[1], snapTo(position[2] + d[2], mm)] : [snapTo(position[0] + d[0], mm), snapTo(position[1] + d[1], mm), position[2]];
        return next.every((v, i) => v === position[i]) ? null : { position: next };
    }
    const d = sub(target, position);
    if (Math.hypot(...d) < 1e-6)
        return null;
    const yawDeg = snapTo(Math.atan2(d[1], d[0]) / RAD, deg);
    const pitchDeg = Math.max(-89, Math.min(89, snapTo(Math.atan2(d[2], Math.hypot(d[0], d[1])) / RAD, deg)));
    // Radians as the world files write them (1.5708): four decimals is a hundredth of a degree.
    const rotation = Math.round((yawDeg - (Number(view.yaw_deg) || 0)) * RAD * 1e4) / 1e4, patch = {};
    if (Math.abs(rotation - Number(u.rotation ?? 0)) > 1e-4)
        patch.rotation = rotation;
    if (pitchDeg !== (view.pitch_deg ?? -30)) {
        const tweaks = u.channels ?? [], tweak = { ...(tweaks.find(t => t.id === channel.id) ?? { id: channel.id }), view: { ...view, pitch_deg: pitchDeg } };
        patch.channels = tweaks.some(t => t.id === channel.id) ? tweaks.map(t => t.id === channel.id ? tweak : t) : [...tweaks, tweak];
    }
    return Object.keys(patch).length ? patch : null;
}

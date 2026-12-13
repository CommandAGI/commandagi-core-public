/**
 * A simulation's cameras (docs/formats.md § a simulation on a thread, its cameras): where a host with no page draws the
 * scene it steps from, so a session sees what the scene holds. The scene's `cameras` (sim.js validates them: metres, as
 * the scene) come from the design's camera units (a unit whose definition declares a `video` channel: in a design its
 * frames are the scene, scene-cameras.js unitCameras) or are declared in its scene. A scene with none is seen by a
 * framing camera: one aimed at the middle of what the scene places, far enough back to hold all of it.
 *
 *   unitSceneCameras(units, defOf)  → the scene's `cameras` of a design's camera units (`defOf(deviceAddress)` → the
 *                                     unit's definition, or null)
 *   cameraStreams(scene)            → [{ channel, label, camera, width, height, hz, depth }]: what a host draws. The first
 *                                     is the embodiment's `cam-head` channel and carries its `depth` channel too; each
 *                                     other camera is a channel of its id. `camera` is scene-render.js cameraOf's, in mm
 *   framingCamera(scene)            → the camera of a scene that declares none (mm)
 *
 * Pure: no DOM, no engine, no files.
 */
import { unitCameras } from './scene-cameras.js';
import { channelCamera } from './scene-render.js';

/** The picture a camera of the scene takes when it says nothing else: scene-render.js channelCamera's default. */
export const SCENE_CAMERA = Object.freeze({ width: 320, height: 240, hz: 5, fov_deg: 60 });
/** The channels an embodiment of a simulation declares for its first camera (core ontology.ts defaultRobotChannels). */
export const HEAD_CHANNEL = 'cam-head', DEPTH_CHANNEL = 'depth';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** A unit's id as a camera's: the scene's ids are lower case letters, digits and `-`. */
const cameraId = s => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 48) || 'camera';

/**
 * The scene's `cameras` of a design's units: each `video` channel of a unit's definition (with the unit's own channel
 * tuning) is one camera, standing where the unit stands and looking along its lens (scene-render.js channelCamera:
 * the unit's place in mm and its rotation, the channel's `view`). A unit with one camera is named by its id, one with
 * more by `<id>-<channel>`. `units`: { uid | id, deviceAddress, position (mm), rotation (rad), channels? }.
 */
export function unitSceneCameras(units = [], defOf = () => null) {
    const found = unitCameras(units.map(u => ({ ...u, uid: u.uid ?? u.id })), defOf), per = new Map();
    for (const c of found)
        per.set(c.unit.uid, (per.get(c.unit.uid) ?? 0) + 1);
    return found.map(({ unit, channel }) => {
        const { camera, width, height, hz } = channelCamera({ position: unit.position ?? [0, 0, 0], rotation: unit.rotation ?? 0 }, channel);
        const m = v => v.map(x => x / 1000);
        return { id: cameraId(per.get(unit.uid) > 1 ? `${unit.uid}-${channel.id}` : unit.uid), at: m(camera.at), look_at: m(camera.look_at), up: camera.up, fov_deg: camera.fov_deg, width, height, hz };
    });
}

/** How far a body reaches from where it stands (m), by its shape; a shape with no size given reaches a quarter metre. */
function reach(shape = {}) {
    const n = x => (typeof x === 'number' && Number.isFinite(x) ? Math.abs(x) : 0);
    if (shape.type === 'box')
        return [n(shape.hx), n(shape.hy), n(shape.hz)];
    if (shape.type === 'sphere')
        return [n(shape.r), n(shape.r), n(shape.r)];
    if (shape.type === 'capsule' || shape.type === 'cylinder')
        return [n(shape.r), n(shape.r), n(shape.half) + (shape.type === 'capsule' ? n(shape.r) : 0)];
    return [0.25, 0.25, 0.25];
}
/** A robot's reach from its base when nothing says more: an arm's or a mobile base's working space. */
const ROBOT_REACH = 0.4;

/**
 * The camera of a scene that declares none: looking at the middle of the box that holds its bodies (the floor, a
 * heightfield and a body called `ground` left out) and its robots, from in front (-y) and 35 degrees to the left,
 * 30 degrees above, as far back as a 50 degree lens needs to hold the whole box. → cameraOf's camera, in mm.
 */
export function framingCamera(scene = {}) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const take = (at, r) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], at[i] - r[i]); hi[i] = Math.max(hi[i], at[i] + r[i]); } };
    const placed = at => Array.isArray(at) && at.length === 3 && at.every(v => typeof v === 'number' && Number.isFinite(v));
    for (const b of scene.bodies ?? [])
        if (b.id !== 'ground' && b.shape?.type !== 'heightfield' && placed(b.at))
            take(b.at, reach(b.shape));
    for (const r of scene.robots ?? [])
        if (placed(r.at))
            take(r.at, [ROBOT_REACH, ROBOT_REACH, ROBOT_REACH]);
    const empty = lo[0] === Infinity, centre = empty ? [0, 0, 0] : lo.map((v, i) => (v + hi[i]) / 2);
    const radius = empty ? 1 : Math.max(0.2, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
    const fov = 50, distance = radius / Math.sin(fov / 2 * Math.PI / 180) * 1.05, yaw = 35 * Math.PI / 180, pitch = 30 * Math.PI / 180;
    const dir = [-Math.sin(yaw) * Math.cos(pitch), -Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
    const mm = v => v.map(x => x * 1000);
    return { at: mm(centre.map((v, i) => v + dir[i] * distance)), look_at: mm(centre), up: [0, 0, 1], fov_deg: fov };
}

/**
 * What a host draws of `scene`: one stream a camera. The first camera (the scene's first, else the framing camera) is
 * the `cam-head` channel with its depth; every other camera of the scene is a channel of its own id, colour only.
 */
export function cameraStreams(scene = {}) {
    const declared = (scene.cameras ?? []).filter(c => ID.test(c?.id ?? ''));
    const of = c => ({ camera: { at: c.at.map(v => v * 1000), look_at: c.look_at.map(v => v * 1000), up: c.up ?? [0, 0, 1], fov_deg: c.fov_deg ?? SCENE_CAMERA.fov_deg }, width: c.width ?? SCENE_CAMERA.width, height: c.height ?? SCENE_CAMERA.height, hz: c.hz ?? SCENE_CAMERA.hz });
    if (!declared.length)
        return [{ channel: HEAD_CHANNEL, label: 'Scene camera', camera: framingCamera(scene), width: SCENE_CAMERA.width, height: SCENE_CAMERA.height, hz: SCENE_CAMERA.hz, depth: true }];
    return declared.map((c, i) => ({ channel: i === 0 ? HEAD_CHANNEL : c.id, label: c.id, ...of(c), depth: i === 0 }));
}

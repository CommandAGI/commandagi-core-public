/**
 * A camera of a robot of bodies (a G1's head camera, a person's eyes) and where it sees from. A G1's head camera as a picture (docs/g1.md § what it senses): its RealSense D435i's colour or depth channel, at its
 * mount on the torso (`mount.position_mm` in the model at home, `pitch_rad` down), drawn from a frame of the scene
 * with scene-render.js. The same function draws it in the host (adapters/g1-sim.js) and in the page (world-sim.js),
 * so a first-person view is one picture wherever it is asked for. The body the lens is in (the head's convex shell) is
 * left out: the lens looks out through it. Pure: no DOM, no engine.
 */
import { sceneMeshes, renderScene } from './scene-render.js';
import { g1Model } from './g1.js';
import { bodyId, lookFrames } from './sim-bodies.js';
import { bodyPose } from './sim.js';

const rotq = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
/**
 * Where a sensor's mount is: the body that carries its node and its offset in that body's frame (m). `scene` is the
 * scene with the robot placed (its bodies' `at`); `person` the placement ({ id, definition, at, yaw, look?, carried? }:
 * a person as sim-bodies.js placeBodyRobots gives it). A person's look moves the mount with the segment it is on, as
 * it moves the segment's joints and hull (lookFrames).
 */
export function mountOf(scene, person, mount) {
    const carried = person.carried instanceof Map ? person.carried : person.carried ? new Map(person.carried) : null, node = carried?.get(mount.node);
    const body = node ? bodyId(person.id, node) : g1Model(person.definition, person.id).carrierOf(mount.node), spec = (scene.bodies ?? []).find(b => b.id === body);
    if (!spec)
        throw Error(`${person.id}: no body carries ${mount.node}`);
    const rest = mount.position_mm.map(v => v / 1000), m = person.look ? lookFrames(person.definition, person.look).point(mount.node, rest) : rest;
    const y = person.yaw ?? 0, c = Math.cos(y), s = Math.sin(y), at = person.at ?? [0, 0, 0];
    const d = [at[0] + c * m[0] - s * m[1] - spec.at[0], at[1] + s * m[0] + c * m[1] - spec.at[1], at[2] + m[2] - spec.at[2]];
    // The body starts turned by the yaw alone: its frame's axes are the model's.
    return { body, offset: [c * d[0] + s * d[1], -s * d[0] + c * d[1], d[2]] };
}
/**
 * Where a camera channel of a robot of bodies sees from at `frame` (the scene's layout `layout`): its mount on the body
 * that carries it, as that body is now (a person's eyes as its head turns and nods; walk mode draws from it,
 * docs/fpv-walker.md § decisions 7). → { at: [x, y, z] (world, m), q: [x, y, z, w] (the lens's turn: its x looks
 * out, its z is up), forward, up (world, unit), body (the body that carries it), view (the channel's) }.
 */
export function eyePose({ scene, layout, frame, person, channel = 'camera' }) {
    const ch = (person.definition.channels ?? []).find(c => c.id === channel);
    if (!ch?.mount)
        throw Error(`${person.id} has no camera channel ${channel}`);
    const m = mountOf(scene, person, ch.mount), pose = bodyPose(layout, frame, m.body);
    if (!pose)
        throw Error(`${m.body} is not in the frame`);
    const { p, q } = pose;
    const off = rotq(q, m.offset), pitch = ch.mount.pitch_rad ?? 0, h = pitch / 2, n = [Math.sin(h), Math.cos(h)];
    return {
        at: p.map((v, i) => v + off[i]),
        // The body's turn, then the mount's pitch down about its y.
        q: [q[0] * n[1] - q[2] * n[0], q[3] * n[0] + q[1] * n[1], q[2] * n[1] + q[0] * n[0], q[3] * n[1] - q[1] * n[0]],
        forward: rotq(q, [Math.cos(pitch), 0, -Math.sin(pitch)]), up: rotq(q, [Math.sin(pitch), 0, Math.cos(pitch)]),
        body: m.body, view: ch.view ?? {},
    };
}
/**
 * The picture of `channel` (`head-color` or `head-depth`) at `frame` (the scene's layout `layout`). `meshes`: the
 * scene's meshes at that frame when the caller has them (a view's), else they are made here. → { width, height, data
 * (RGBA), depth (mm along the lens's axis; Infinity where nothing is), channel }.
 */
export function headCamera({ scene, layout, frame, person, channel = 'head-color', meshes = null }) {
    const e = eyePose({ scene, layout, frame, person, channel }), at = e.at.map(v => v * 1000), fwd = e.forward, up = e.up;
    const view = e.view, width = view.width ?? 320, height = view.height ?? 240;
    const drawn = (meshes ?? sceneMeshes({ scene, layout, frame })).filter(x => x.id !== `sim:${e.body}`);
    return { ...renderScene(drawn, { at, look_at: at.map((v, i) => v + fwd[i] * 1000), up, fov_deg: view.fov_deg ?? 58 }, { width, height, clip: true }), channel, view };
}

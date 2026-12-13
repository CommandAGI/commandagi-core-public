/**
 * A camera's calibration run (docs/formats.md § a camera; docs/engineering.md § a camera's calibration): an arm of a
 * simulation scene holds a marker (hand-eye.js CALIBRATION_MARKER) and moves it through N poses in a camera's view; the
 * camera's frames of each pose are drawn headless (scene-render.js, the marker with them), each dot is found in the
 * frame by its colour, and the camera's intrinsics and its pose against the arm are solved from every view at once
 * (hand-eye.js solveHandEye: Zhang's intrinsics, Park–Martin's A·X = X·B, one Levenberg–Marquardt refinement with the
 * lens's Brown–Conrady distortion), with the
 * reprojection residual and the pose bounds it implies. The arm is placed at each pose's joints (kinematic: no servo is
 * stepped); the poses are chosen by inverse kinematics so the marker faces the camera from where the world places it.
 *
 * The run is of the world, `reality: simulation`, as every record in it (src sim): its result is the `<camera>` a unit's
 * calibration takes, said to be simulated. A simulated calibration never counts as physical evidence; the same run on
 * a physical cell is the camera's own frames, and not done here.
 *
 * Streams: the arm's channel (a `command` with each pose's joints, then the `state` it holds), the camera's `video.mjpeg`
 * (one frame a pose), and `calibration` (an event per view: kept with its dots' pixels, or left out and why; then the
 * solution). `evidence/calibration.json` holds the views and the solution.
 */
import { RunWriter } from './streams.js';
import { channelsOf } from '../../domain/world/streams.js';
import { simLayout } from '../../domain/world/sim.js';
import { robotModel, forward, placement, inverse, quatOf } from '../../domain/world/sim-robots.js';
import { sceneMeshes, renderScene, channelCamera, cameraOf, markerMeshes } from '../../domain/world/scene-render.js';
import { CALIBRATION_MARKER, DISTORTION, markerDots, solveHandEye, compose, apply, rotationOf } from '../../domain/world/hand-eye.js';
import { encodeJpeg } from '../../domain/world/protocols/screen-frames.js';
import { rngOf } from '../../domain/world/policy-loop.js';

const enc = s => new TextEncoder().encode(s);
export const CAMERA_CALIBRATION = 'camera-calibration';
const STREAM = Object.freeze({ id: 'calibration', dir: 'out', medium: 'records', format: CAMERA_CALIBRATION });
/**
 * Where the marker sits on the tool (its frame in the tool's: metres, a rotation vector): a plate beside the SO-101's
 * wrist, its face along the tool's −x (the tool's −z is along the fingers), so the fingers can point down at the bench
 * while the face looks back at a camera above it. `axis`: the tool axis the face looks along, for the poses' inverse
 * kinematics. The solver is never told the mount; it finds it (the result's `marker`).
 */
export const MARKER_MOUNT = Object.freeze({ axis: '-x', t: Object.freeze([-0.03, 0.003, 0.02]), w: Object.freeze([0.02, -Math.PI / 2, -0.03]) });
/**
 * The lens's terms a run fits by default: the radial k1 and k2. The marker's four dots cannot tell the tangential p1, p2
 * from the principal point and the camera's turn: fitting them doubles the rotation bound (0.27° → 0.69° in the cell
 * of tests/workbench/camera-calibration.test.mjs). A target with more points may fit all five (`--distortion`).
 */
export const RUN_DISTORTION = Object.freeze(['k1', 'k2']);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const unitOf = a => { const n = Math.hypot(...a); return a.map(x => x / n); };
const round = (x, d = 6) => Number(x.toFixed(d));

/** A frame of the scene with every body where the scene puts it and the robot `id` at `q` (model order). */
function kinematicFrame(scene, layout, model, id, q) {
    const frame = new Float64Array(layout.fields.length);
    for (const b of layout.bodies) {
        const body = scene.bodies.find(x => x.id === b.id);
        frame.set([...body.at, ...(body.rot ?? [0, 0, 0, 1])], b.at);
    }
    const r = layout.robots.find(x => x.id === id);
    r.joints.forEach((n, k) => { frame[r.at + 3 * k] = q[model.joints.findIndex(j => j.name === n)]; });
    return frame;
}

/**
 * The poses the arm shows the marker in: inverse kinematics to a point `depth` metres in front of the camera, the
 * marker's face turned toward the camera within `tilt` rad, kept when the marker's dots fall inside the picture with a
 * margin. `camera` is the camera as the world places it: it only chooses the poses; nothing solved reads it.
 */
function plannedPoses({ model, place, seed: q0, camera, width, height, count, rng, mount, tries = 60 }) {
    const view = cameraOf(camera, width, height), at = camera.at.map(v => v / 1000), fwd = unitOf(sub(camera.look_at.map(v => v / 1000), at));
    const right = unitOf([fwd[1] * camera.up[2] - fwd[2] * camera.up[1], fwd[2] * camera.up[0] - fwd[0] * camera.up[2], fwd[0] * camera.up[1] - fwd[1] * camera.up[0]]);
    const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
    const out = [];
    for (let n = 0; n < count * tries && out.length < count; n++) {
        const depth = rng.range([0.2, 0.4]), a = rng.range([-0.35, 0.35]) * depth, b = rng.range([-0.05, 0.4]) * depth;
        const centre = at.map((v, i) => v + fwd[i] * depth + right[i] * a + up[i] * b);
        const along = unitOf(unitOf(sub(at, centre)).map(v => v + rng.range([-0.4, 0.4])));
        const seed = Float64Array.from(q0);
        const chain = model.joints.slice(0, model.chain);
        chain.forEach((j, i) => { seed[i] = Math.min(j.hi, Math.max(j.lo, seed[i] + rng.range([-0.6, 0.6]))); });
        // The tool goes where the face is less the plate's offset from the wrist, which is along the face (MARKER_MOUNT).
        const to = centre.map((v, i) => v - along[i] * Math.abs(mount.t[0]));
        let ik;
        try {
            ik = inverse(model, seed, place, { to, axis: MARKER_MOUNT.axis, along, iterations: 400 });
        }
        catch {
            continue;
        }
        if (ik.error > 0.002 || ik.angle > 0.03)
            continue;
        const fk = forward(model, ik.q, place), marker = compose({ R: fk.tool.R, t: fk.tool.p }, mount.pose);
        const corners = CALIBRATION_MARKER.dots.flatMap(d => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => apply(marker, [d.at[0] + sx * CALIBRATION_MARKER.dot / 2, d.at[1] + sy * CALIBRATION_MARKER.dot / 2, 0])));
        const seen = corners.map(p => view.project(p.map(x => x * 1000)));
        if (seen.some(p => !p || p.x < 6 || p.y < 6 || p.x > width - 6 || p.y > height - 6))
            continue;
        // The face must turn toward the camera: a dot seen edge-on is a sliver, not a square.
        const normal = [marker.R[2], marker.R[5], marker.R[8]], toCam = unitOf(sub(at, marker.t));
        if (normal[0] * toCam[0] + normal[1] * toCam[1] + normal[2] * toCam[2] < 0.5)
            continue;
        const area = k => { const p = seen.slice(4 * k, 4 * k + 4); return Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % 4]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2; };
        out.push({ q: ik.q, marker, areas: CALIBRATION_MARKER.dots.map((_, k) => area(k)) });
    }
    return out;
}

/**
 * `sink`: the folder that holds runs/ (the world's); `world`: the world as read (its units); `worldRef`: the ref
 * run.json writes for it; `scene`: the world's scene (sim.js sceneOf); `camera`: the camera unit's uid; `channel`: its
 * video channel's id (the first when none); `robot`: the scene robot that holds the marker (the first when none);
 * `cameraDefinition`, `robotDefinition`: the definitions their refs name; `poses`: how many views to keep; `seed`: the
 * draw of the poses; `distortion`: the lens's terms the solve fits (RUN_DISTORTION by default); `principal`:
 * person:<id> | agent:<id>; `replica`; `now`.
 * → { run, camera: the `<camera>` for the unit's calibration (run: `runs/<id>/run.json` from the sink), solution, views }.
 * Throws before any run is written when the world has no such camera or arm.
 */
export async function runCameraCalibration(sink, { world, worldRef, scene, camera: uid, channel: channelId = null, robot: robotId = null, cameraDefinition, robotDefinition, poses = 12, seed = 1, distortion = RUN_DISTORTION, principal, replica, now }) {
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a calibration run needs the principal that starts it (person:<id> or agent:<id>)');
    const unit = (world?.units ?? []).find(u => u.uid === uid);
    if (!unit)
        throw Error(`the world has no unit ${uid} (its units: ${(world?.units ?? []).map(u => u.uid).join(', ') || 'none'})`);
    const channel = channelsOf(cameraDefinition, unit).find(c => c.format === 'video' && (!channelId || c.id === channelId));
    if (!channel)
        throw Error(`unit ${uid} has no video channel${channelId ? ` ${channelId}` : ''}: there is no camera to calibrate`);
    const entry = (scene.robots ?? []).find(r => !robotId || r.id === robotId);
    if (!entry)
        throw Error(`the scene has no robot ${robotId ?? ''} to hold the marker (its robots: ${(scene.robots ?? []).map(r => r.id).join(', ') || 'none'})`);
    const model = robotModel(robotDefinition, entry.device);
    const armChannel = (robotDefinition.channels ?? []).find(c => c?.kinematics);
    if (!Number.isInteger(poses) || poses < 4)
        throw Error(`a calibration needs at least 4 poses, not ${poses}`);
    // In a simulation the camera is where the world places it; the run measures that, never an earlier calibration.
    const { camera: placed, width, height } = channelCamera(unit, channel);
    const worldPlace = placement(entry), basePlace = placement({ at: [0, 0, 0] });
    const mount = { pose: { R: rotationOf(MARKER_MOUNT.w), t: [...MARKER_MOUNT.t] }, t: MARKER_MOUNT.t };
    const start = Float64Array.from(model.joints.map(j => entry.joints[j.name]));
    const rng = rngOf(seed);
    const planned = plannedPoses({ model, place: worldPlace, seed: start, camera: placed, width, height, count: poses * 3, rng, mount });
    if (planned.length < 4)
        throw Error(`the arm ${entry.id} cannot show the marker to ${uid} from where the world places them: ${planned.length} pose(s) found`);

    // Only the arm that holds the marker is drawn with the bodies: another robot of the scene stays out of the picture.
    const layout = simLayout(scene);
    const devices = { [entry.device]: robotDefinition };
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    let clock = Date.parse((now ?? (() => new Date().toISOString()))());
    const stamp = () => new Date(clock).toISOString();
    const run = await RunWriter.start(sink, { ofRef: worldRef, reality: 'simulation', replica, now: stamp, kind: 'recipe', title: `Calibrate ${uid}.${channel.id} against ${entry.id}: ${poses} poses`, simulator: { driver: CAMERA_CALIBRATION, settings: { camera: uid, channel: channel.id, robot: entry.id, poses, seed, width, height, distortion: distortion.join(',') || 'none' } } });
    run.join({ [who]: id, reason: 'calibrates the camera' });
    try {
        const arm = await run.open({ uid: entry.id, device: entry.device }, { id: armChannel?.id ?? 'joints', dir: armChannel?.dir ?? 'inout', medium: 'records', format: armChannel?.format ?? 'servo-bus' }, { reason: 'holds the marker' });
        const video = await run.open({ uid, device: unit.device }, channel, { format: 'mjpeg', reason: 'sees the marker' });
        const log = await run.open(null, STREAM);
        const views = [], kept = [];
        for (const [i, pose] of planned.entries()) {
            if (kept.length >= poses)
                break;
            clock += 1000;
            const values = Object.fromEntries(model.joints.map((j, k) => [j.name, round(pose.q[k])]));
            arm.append({ src: 'sim', kind: 'command', verb: 'move', values: Object.fromEntries(Object.entries(values).map(([k, v]) => [`${k}.target`, v])) });
            clock += 500;
            arm.append({ src: 'sim', kind: 'state', status: 'idle', values: Object.fromEntries(Object.entries(values).map(([k, v]) => [`${k}.q`, v])) });
            const frame = kinematicFrame(scene, layout, model, entry.id, pose.q);
            const img = renderScene([...sceneMeshes({ scene: { ...scene, robots: [entry] }, layout, frame, devices }), ...markerMeshes(CALIBRATION_MARKER, pose.marker)], placed, { width, height });
            await video.appendFrame(encodeJpeg(img.data, width, height, Number(channel.view?.quality) || 85), stamp());
            // The dots are found in the picture as drawn, before it is compressed: the frame recorded is for a person.
            const dots = markerDots(img, CALIBRATION_MARKER.dots);
            const short = dots.findIndex((d, k) => !d.pixel || d.edge || d.count < Math.max(12, 0.85 * pose.areas[k]));
            const tool = forward(model, pose.q, basePlace).tool;
            const view = { pose: i + 1, joints: values, dots: dots.map(d => ({ pixel: d.pixel ? d.pixel.map(x => round(x, 3)) : null, count: d.count })) };
            if (short >= 0) {
                const d = dots[short];
                const reason = !d.pixel ? `dot ${short + 1} is not seen` : d.edge ? `dot ${short + 1} is cut by the picture's edge` : `dot ${short + 1} is partly hidden (${d.count} of about ${Math.round(pose.areas[short])} pixels)`;
                log.append({ src: 'sim', kind: 'event', event: 'view', data: { ...view, kept: false, reason } });
                views.push({ ...view, kept: false, reason });
                continue;
            }
            log.append({ src: 'sim', kind: 'event', event: 'view', data: { ...view, kept: true } });
            views.push({ ...view, kept: true });
            kept.push({ tool: { R: tool.R, t: tool.p }, points: CALIBRATION_MARKER.dots.map((d, k) => ({ marker: [d.at[0], d.at[1], 0], size: CALIBRATION_MARKER.dot, pixel: dots[k].pixel })) });
        }
        if (kept.length < 4)
            throw Error(`only ${kept.length} of ${views.length} views saw every dot of the marker: a calibration needs at least 4`);
        const nominalFocal = height / 2 / Math.tan((placed.fov_deg ?? 60) * Math.PI / 360);
        const solution = solveHandEye(kept, { width, height, guess: { fx: nominalFocal, fy: nominalFocal }, distortion });
        // The camera in the world: the arm's placement, then the camera in the arm's base frame.
        const inWorld = compose({ R: worldPlace.R, t: worldPlace.p }, solution.camera);
        const q = quatOf(inWorld.R), mq = quatOf(solution.marker.R);
        const r = solution.residual;
        const cameraEntry = {
            channel: channel.id, robot: entry.id,
            intrinsics: Object.fromEntries(Object.entries(solution.intrinsics).map(([k, v]) => [k, k === 'width' || k === 'height' ? v : round(v, DISTORTION.includes(k) ? 7 : 4)])),
            extrinsics: { position_mm: inWorld.t.map(v => round(v * 1000, 4)), quaternion: q.map(v => round(v, 8)) },
            marker: { position_mm: solution.marker.t.map(v => round(v * 1000, 4)), quaternion: mq.map(v => round(v, 8)) },
            residual: { rms_px: round(r.rms_px, 4), max_px: round(r.max_px, 4), position_mm: r.position_mm === null ? null : round(r.position_mm, 4), rotation_deg: r.rotation_deg === null ? null : round(r.rotation_deg, 5), views: r.views, points: r.points },
            run: `runs/${run.id}/run.json`, reality: 'simulation', at: clock, by: principal,
        };
        log.append({ src: 'sim', kind: 'event', event: 'solution', data: { intrinsics: cameraEntry.intrinsics, extrinsics: cameraEntry.extrinsics, marker: cameraEntry.marker, residual: cameraEntry.residual, closed_form_rms_px: round(solution.closedForm.rms_px, 4) } });
        await run.put(`runs/${run.id}/evidence/calibration.json`, enc(JSON.stringify({ world: worldRef, camera: { unit: uid, channel: channel.id }, robot: entry.id, reality: 'simulation', marker: CALIBRATION_MARKER, poses, seed, views, solution: { ...cameraEntry, closedForm: { rms_px: solution.closedForm.rms_px }, perView: solution.perView } }, null, 2) + '\n'));
        run.run = { ...run.run, result: { summary: `${uid}.${channel.id}: ${r.rms_px.toFixed(3)} px RMS over ${r.views} views; position within ${r.position_mm?.toFixed(2) ?? '?'} mm (simulated)`, status: 'ok', ref: 'evidence/calibration.json', t: stamp() } };
        await run.close({ reason: `solved from ${kept.length} views` });
        return { run: run.id, camera: cameraEntry, solution, views };
    }
    catch (err) {
        await run.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}

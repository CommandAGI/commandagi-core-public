/**
 * Drag the twin's arm while sim control is on (docs/follow.md § sim control): a press on the twin robot's link in a
 * physical world's view grabs it, and the pointer's target (scene millimetres) becomes joint angles by the robot's
 * inverse kinematics (sim-robots.js `inverse`), sent as jog-twin at most at the policy's rate. The real arm follows the
 * twin through the host's policy and the driver's gate; this module never talks to the real arm. The real arm's pose
 * (GET /devices/latest-state of the physical run) is drawn as a ghost over the twin.
 */
import { robotModel, placement, forward, inverse, chainPoints } from '../../domain/world/sim-robots.js';
import { tether } from '../../domain/world/sim-mesh.js';

/** Joint angles by name → the model's q vector, `seed` where a joint is not named. */
export function qOf(model, angles, seed = new Float64Array(model.joints.length)) {
    const q = Float64Array.from(seed);
    model.joints.forEach((j, i) => { const v = angles?.[j.name]; if (typeof v === 'number' && Number.isFinite(v)) q[i] = v; });
    return q;
}
/** The chain's joint angles by name that put the tool at `toMm` (scene millimetres), from the pose `from` (by name). The gripper keeps its angle. */
export function dragAngles(model, place, from, toMm) {
    const r = inverse(model, qOf(model, from), place, { to: toMm.map(x => x / 1000) });
    return Object.fromEntries(model.joints.slice(0, model.chain).map((j, i) => [j.name, r.q[i]]));
}
/** The ghost of pose `angles` (by name): one bar per segment of the chain, in scene millimetres (scene.js setGhost). */
export function ghostOf(model, place, angles, id = 'ghost') {
    const pts = chainPoints(forward(model, qOf(model, angles), place), model).map(p => p.map(x => x * 1000));
    return pts.slice(1).map((b, i) => ({ id: `${id}:${i}`, ...tether(pts[i], b, 10) }));
}
/**
 * The drag handler for scene.setDrag: { grab(hit), move(target), release() }. `takes(id)` says whether a hit mesh is the
 * twin's link; `pose()` is the twin's angles now; `send(angles)` posts jog-twin. Moves send at most `hz` times a second;
 * the last target is sent on release, so the arm ends where the pointer let go.
 */
export function twinDragHandler({ definition, at = [0, 0, 0], yaw = 0, takes, pose, send, hz = 30, now = () => Date.now() }) {
    const model = robotModel(definition), place = placement({ at, yaw }), gap = 1000 / Math.max(1, hz);
    let held = null, last = -Infinity, pending = null;
    const flush = () => { if (!pending) return; last = now(); const a = pending; pending = null; send(a); };
    return {
        model, place,
        grab(hit) { if (!hit || !takes(hit.id)) return false; held = { from: pose() ?? {} }; return true; },
        move(target) {
            if (!held) return;
            pending = dragAngles(model, place, held.from, target);
            held.from = { ...held.from, ...pending };
            if (now() - last >= gap) flush();
        },
        release() { if (held) flush(); held = null; pending = null; },
    };
}

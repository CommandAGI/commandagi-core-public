/**
 * A robot of a simulation's scene, read in its frames (its state, a body's place, rest), the colour words of its bodies
 * and the waypoints of a pick. Pure: no DOM, no engine. Nothing here reads a person's words: a typed instruction goes to
 * a model agent with tools (docs/devices.md § who answers).
 */
import { bodyPose } from './sim.js';
const NAMED = Object.freeze([
    ['red', [.85, .2, .2]], ['green', [.2, .7, .3]], ['blue', [.2, .35, .85]], ['yellow', [.9, .8, .2]],
    ['orange', [.95, .55, .15]], ['purple', [.55, .3, .75]], ['white', [.92, .92, .92]], ['black', [.08, .08, .08]], ['grey', [.5, .5, .5]]
]);
/** The colour word nearest an RGB colour (0–1 each). */
export function colourWord(rgb) {
    if (!Array.isArray(rgb) || rgb.length < 3)
        return null;
    let best = null, d = Infinity;
    for (const [name, c] of NAMED) {
        const e = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
        if (e < d) {
            d = e;
            best = name;
        }
    }
    return best;
}
/** A robot's state in a frame of the scene's layout (world/sim.js simLayout): joints by name, the tool point (m), the body it holds. */
export function robotState(layout, frame, robotId) {
    const r = layout?.robots?.find(x => x.id === robotId);
    if (!r || !frame)
        return null;
    const joints = {};
    r.joints.forEach((n, k) => { joints[n] = { q: frame[r.at + 3 * k], qd: frame[r.at + 3 * k + 1], target: frame[r.at + 3 * k + 2] }; });
    const t = r.at + 3 * r.joints.length, held = frame[t + 7];
    return { joints, tool: [frame[t], frame[t + 1], frame[t + 2]], toolQ: [frame[t + 3], frame[t + 4], frame[t + 5], frame[t + 6]], held: held >= 0 ? layout.bodies[held]?.id ?? null : null };
}
/** Where a body is in a frame (m), or null. */
export function bodyAt(layout, frame, id) {
    return layout && frame ? bodyPose(layout, frame, id)?.p ?? null : null;
}
/** Whether a robot has come to rest: every joint slower than `speed` (rad/s). */
export const atRest = (state, speed = 0.03) => !!state && Object.values(state.joints).every(j => Math.abs(j.qd) < speed);
/**
 * The tool points (m) of a pick of a box of half size `half` at `at`, coming down from `clear` above it with the
 * gripper pointing down: the tool point is the fixed jaw's inner face, so the box's centre is half its width and a
 * little more along the jaw's axis `axis` from it (the same geometry realtime-robot.test.mjs proves on this arm).
 * → { above, down: [points, top to bottom], lift }.
 */
export function pickPoints(at, { half = 0.0125, clear = 0.07, axis = [1, 0, 0], steps = 6, gap = 0.004 } = {}) {
    const off = half + gap, over = [at[0] - axis[0] * off, at[1] - axis[1] * off];
    const down = Array.from({ length: steps }, (_, k) => [over[0], over[1], at[2] + clear - (clear - 0.005) * (k + 1) / steps]);
    return { above: [at[0], at[1], at[2] + clear], down, lift: [over[0], over[1], at[2] + clear] };
}

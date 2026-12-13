/**
 * A camera's declared field of view, and the one reading of it: where the lens is, which way it looks, and what is
 * inside its frame. The world view draws the frustum and the fleet test checks coverage from this module, so the two
 * never disagree (docs/formats.md § a camera's field of view).
 *
 *   <channel id="cam" … format="video" fieldOfViewDeg={78} frameAspect={[4, 3]} lensAtMm={[0, -17, 21]} />
 *   <unit uid="cam-01" … rotation={2.6642} tilt_deg={0} />
 *
 * `lensAtMm` is the lens in the model's own frame (millimetres, Z up, the model's front at -y when rotation is 0);
 * `fieldOfViewDeg` is the lens's diagonal field; `frameAspect` is the frame's width : height. A unit's `tilt_deg`
 * raises its front above level, positive up; absent is level. A channel without `fieldOfViewDeg` declares no field, so
 * nothing draws a frustum for it and no test claims what it sees.
 */

const DEG = Math.PI / 180;
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/** Throws when a channel's declared field is not a field: `{ at_mm, diagonal_deg, aspect }`, read from the channel's own words. */
export function checkField(field, what = 'channel') {
    if (!vec3(field.at_mm))
        throw Error(`${what}: lensAtMm is the lens in the model's frame, [x, y, z] in millimetres`);
    if (!(Number.isFinite(field.diagonal_deg) && field.diagonal_deg > 0 && field.diagonal_deg < 180))
        throw Error(`${what}: fieldOfViewDeg is the lens's diagonal field in degrees, between 0 and 180`);
    if (!(Array.isArray(field.aspect) && field.aspect.length === 2 && field.aspect.every(a => Number.isFinite(a) && a > 0)))
        throw Error(`${what}: frameAspect is the frame's width and height, two positive numbers`);
    return field;
}

/** A channel's declared field, checked, or null when it declares none. */
export const fieldOf = channel => (channel?.fieldOfViewDeg === undefined ? null : checkField({ at_mm: channel.lensAtMm, diagonal_deg: channel.fieldOfViewDeg, aspect: channel.frameAspect }, `channel ${channel.id ?? '?'}`));

/**
 * The lens of a placed unit in the world's frame: its position, the directions of its frame (forward is where the
 * model's front points), and the tangents of its half field across and up, at a depth of one millimetre.
 */
export function lensOf(unit, channel) {
    const field = fieldOf(channel);
    if (!field)
        throw Error(`channel ${channel?.id ?? '?'} declares no fieldOfViewDeg`);
    const yaw = unit?.rotation ?? 0, tilt = (unit?.tilt_deg ?? 0) * DEG;
    const [x, y, z] = unit?.position ?? [0, 0, 0];
    const [cx, cy, cz] = field.at_mm;
    // The model's frame tilted about its own x (front up) and then turned by the unit's heading.
    const place = ([px, py, pz]) => {
        const y1 = py * Math.cos(tilt) + pz * Math.sin(tilt), z1 = -py * Math.sin(tilt) + pz * Math.cos(tilt);
        return [x + px * Math.cos(yaw) - y1 * Math.sin(yaw), y + px * Math.sin(yaw) + y1 * Math.cos(yaw), z + z1];
    };
    const direction = ([px, py, pz]) => {
        const y1 = py * Math.cos(tilt) + pz * Math.sin(tilt), z1 = -py * Math.sin(tilt) + pz * Math.cos(tilt);
        return [px * Math.cos(yaw) - y1 * Math.sin(yaw), px * Math.sin(yaw) + y1 * Math.cos(yaw), z1];
    };
    const [w, h] = field.aspect, halfTan = Math.tan(field.diagonal_deg * DEG / 2) / Math.hypot(w, h);
    return {
        at: place([cx, cy, cz]),
        forward: direction([0, -1, 0]),
        right: direction([1, 0, 0]),
        up: direction([0, 0, 1]),
        hTan: w * halfTan,
        vTan: h * halfTan,
        diagonal_deg: field.diagonal_deg,
        aspect: [w, h]
    };
}

/** Whether a point (world millimetres) is inside the lens's frame. */
export function sees(lens, p) {
    const v = [p[0] - lens.at[0], p[1] - lens.at[1], p[2] - lens.at[2]];
    const depth = v[0] * lens.forward[0] + v[1] * lens.forward[1] + v[2] * lens.forward[2];
    if (!(depth > 0))
        return false;
    const across = v[0] * lens.right[0] + v[1] * lens.right[1] + v[2] * lens.right[2];
    const height = v[0] * lens.up[0] + v[1] * lens.up[1] + v[2] * lens.up[2];
    return Math.abs(across) <= lens.hTan * depth && Math.abs(height) <= lens.vTan * depth;
}

/**
 * The frame's edges to `far_mm` from the lens, as segments [a, b] in world millimetres: four edges from the lens and
 * the rectangle they end on. What the world view draws.
 */
export function frustumSegments(lens, far_mm = 4000) {
    const centre = lens.at.map((a, i) => a + lens.forward[i] * far_mm);
    const dx = lens.right.map(r => r * lens.hTan * far_mm), dy = lens.up.map(u => u * lens.vTan * far_mm);
    const corner = (sx, sy) => centre.map((c, i) => c + sx * dx[i] + sy * dy[i]);
    const [a, b, c, d] = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    return [[lens.at, a], [lens.at, b], [lens.at, c], [lens.at, d], [a, b], [b, c], [c, d], [d, a]];
}

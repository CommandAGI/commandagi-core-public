/**
 * The `tactile` channel format (docs/devices.md § a tactile skin): a skin of taxels, a grid of pressure cells on one
 * face of a device's link, recorded as a `bytes` stream of frames. A tactile channel is a channel like any other: a
 * device declares it, and no device becomes a "tactile device".
 *
 *   { id, dir: 'out', medium: 'bytes', format: 'tactile', skin: { link, at_mm, normal, along, rows, cols, pitch_mm,
 *     thickness_mm?, saturation_kpa? } }
 *
 * `link` names the joint whose link carries the skin (the gripper's jaw, the carrier's last joint). `at_mm` is the
 * grid's centre on the face, in that joint's frame; `normal` the face's outward normal there (where a contact presses
 * from); `along` the direction a row runs (its columns step along it), in the face. The rows step along
 * `normal × along`. Cell [r, c] is centred at at + along·(c − (cols−1)/2)·pitch + across·(r − (rows−1)/2)·pitch.
 *
 * The stream's frames are `t`, then each taxel's pressure row by row (`p.<row>.<col>`), f32, in kPa; the encoding
 * declares the grid's `shape: [rows, cols]` and its `unit` (bytes.js). Pure: no DOM, no files.
 */
const finite = x => typeof x === 'number' && Number.isFinite(x);
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
export const TACTILE = 'tactile';
/** The unit every tactile frame's pressures are in. */
export const TACTILE_UNIT = 'kPa';
/** How many taxels a skin may have along each side: 4096 cells, 16 KiB a frame. */
export const MAX_TAXELS_PER_SIDE = 64;
const SKIN_FIELDS = ['link', 'at_mm', 'normal', 'along', 'rows', 'cols', 'pitch_mm', 'thickness_mm', 'saturation_kpa'];
/** What is wrong with a skin, one sentence each (none: it is a skin). */
export function skinProblems(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s))
        return ['skin is { link, at_mm, normal, along, rows, cols, pitch_mm, thickness_mm?, saturation_kpa? }'];
    const out = [];
    for (const k of Object.keys(s))
        if (!SKIN_FIELDS.includes(k))
            out.push(`skin.${k} is not a field of a skin (${SKIN_FIELDS.join(', ')})`);
    if (typeof s.link !== 'string' || !s.link)
        out.push('skin.link names the joint whose link carries the skin');
    if (!vec3(s.at_mm))
        out.push('skin.at_mm is [x, y, z] in millimetres, in the frame of its link');
    for (const k of ['normal', 'along'])
        if (!vec3(s[k]) || !(Math.hypot(...s[k]) > 1e-9))
            out.push(`skin.${k} is a direction [x, y, z]`);
    if (vec3(s.normal) && vec3(s.along) && Math.abs(dot(unit(s.normal), unit(s.along))) > 1e-6)
        out.push('skin.along lies in the face: it is square to skin.normal');
    for (const k of ['rows', 'cols'])
        if (!(Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= MAX_TAXELS_PER_SIDE))
            out.push(`skin.${k} is a whole number of taxels, 1 to ${MAX_TAXELS_PER_SIDE}`);
    for (const k of ['pitch_mm', 'thickness_mm', 'saturation_kpa'])
        if ((k === 'pitch_mm' || s[k] !== undefined) && !(finite(s[k]) && s[k] > 0))
            out.push(`skin.${k} is a number above 0`);
    return out;
}
/** The frames a tactile channel's stream holds: t, then every taxel's pressure row by row, f32, with its shape and unit. */
export function tactileEncoding(skin) {
    const fields = ['t'];
    for (let r = 0; r < skin.rows; r++)
        for (let c = 0; c < skin.cols; c++)
            fields.push(`p.${r}.${c}`);
    return { type: 'frames', dtype: 'f32', fields, endian: 'little', shape: [skin.rows, skin.cols], unit: TACTILE_UNIT };
}
/** What is wrong with a channel that says it is tactile (none: it is one). */
export function tactileChannelProblems(c) {
    const out = [];
    if (c.dir !== 'out' || c.medium !== 'bytes')
        out.push('a tactile channel is dir out, medium bytes');
    out.push(...skinProblems(c.skin));
    if (!out.length && c.encoding !== undefined && JSON.stringify(c.encoding) !== JSON.stringify(tactileEncoding(c.skin)))
        out.push('a tactile channel\'s encoding is its skin\'s (tactileEncoding): leave it out, it is written from the skin');
    return out;
}
/**
 * A skin's taxels in its link's frame, in metres: { centres: [[x, y, z]] row by row, normal, along, across (unit
 * vectors), pitch (m), area (m² of one taxel), thickness (m), saturation (kPa or Infinity), rows, cols }.
 */
export function taxelGrid(skin) {
    const n = unit(skin.normal), u = unit(skin.along), v = cross(n, u), p = skin.pitch_mm / 1000, at = skin.at_mm.map(x => x / 1000), centres = [];
    for (let r = 0; r < skin.rows; r++)
        for (let c = 0; c < skin.cols; c++) {
            const a = (c - (skin.cols - 1) / 2) * p, b = (r - (skin.rows - 1) / 2) * p;
            centres.push([0, 1, 2].map(k => at[k] + u[k] * a + v[k] * b));
        }
    return { centres, normal: n, along: u, across: v, at, pitch: p, area: p * p, thickness: (skin.thickness_mm ?? 1) / 1000, saturation: skin.saturation_kpa ?? Infinity, rows: skin.rows, cols: skin.cols };
}
/**
 * The taxel a contact point lies on, or -1: `d` is the point less the grid's centre, and `n`, `u`, `v` the grid's
 * normal, along and across, all in one frame (metres). A point further than the skin's thickness off the face is on
 * another face of the link, not on the skin.
 */
export function taxelAt(grid, d, n, u, v) {
    if (Math.abs(dot(d, n)) > grid.thickness + 1e-4)
        return -1;
    const c = Math.floor(dot(d, u) / grid.pitch + grid.cols / 2), r = Math.floor(dot(d, v) / grid.pitch + grid.rows / 2);
    return r >= 0 && r < grid.rows && c >= 0 && c < grid.cols ? r * grid.cols + c : -1;
}
/** Forces on the taxels (N, one per taxel) as their pressures (kPa), each held at the skin's saturation. */
export function pressures(grid, forces) {
    return Float64Array.from(forces, f => Math.min(f / grid.area / 1000, grid.saturation));
}
/** The force a frame of pressures (kPa) says the skin carries (N): Σ p·A. */
export const totalForce = (grid, kpa) => Array.from(kpa).reduce((s, p) => s + p * 1000 * grid.area, 0);
/**
 * The skin a definition's tactile channel declares, from a `<tactile>` of the 3D document that draws the link
 * (3d-core tactile-skins.ts: millimetres in the body's frame): `link` names the joint whose link that body is. When the
 * link's frame is not the body's (a chain's joint frame), the caller turns `at`, `normal` and `along` into it first.
 */
export function skinOfDesign(t, link) {
    const skin = { link, at_mm: [...t.at], normal: [...t.normal], along: [...t.along], rows: t.rows, cols: t.cols, pitch_mm: t.pitch, ...(t.thickness !== undefined ? { thickness_mm: t.thickness } : {}), ...(t.saturation !== undefined ? { saturation_kpa: t.saturation } : {}) };
    const problems = skinProblems(skin);
    if (problems.length)
        throw Error(`tactile ${t.id ?? ''}: ${problems.join('; ')}`);
    return skin;
}
/**
 * The colour of a taxel in a heat map, [r, g, b] each 0 to 1: dark blue at no pressure, then cyan, yellow, red at
 * `max` kPa and above. One scale for a skin, so a viewer's frames compare.
 */
export function heatColor(kpa, max) {
    const x = Math.max(0, Math.min(1, max > 0 ? kpa / max : 0));
    const stops = [[0.1, 0.14, 0.32], [0.1, 0.65, 0.85], [0.98, 0.88, 0.2], [0.9, 0.12, 0.1]], f = x * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), a = stops[i], b = stops[i + 1], k = f - i;
    return [0, 1, 2].map(c => a[c] + (b[c] - a[c]) * k);
}
/** The scale a skin's heat map is drawn on: its saturation, else the larger of 50 kPa and the pressure this reading reaches. */
export const heatScale = (grid, kpa) => Number.isFinite(grid.saturation) ? grid.saturation : Math.max(50, ...kpa);
/**
 * The reading at the playhead: the last frame of `frames` ([t (s), …pressures]) at or before `t` (s), as its
 * pressures; the first frame when `t` is before it; null for no frames.
 */
export function readingAt(frames, t) {
    if (!frames.length)
        return null;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (frames[mid][0] <= t)
            lo = mid;
        else
            hi = mid - 1;
    }
    return frames[lo].slice(1);
}

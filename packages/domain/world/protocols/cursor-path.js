/**
 * The drawn cursor's path (docs/computer-use.md § the overlay cursor). The overlay draws a cursor that moves to
 * each target an agent acts on, so a person can follow a recording. This module is only the math: it never sends
 * an input and never waits. The real input lands at the coordinates and the time the agent chose; this path is a
 * picture of it.
 *
 * Pure. Points are the frame's pixels. Timing follows Fitts's law: duration = A + B · log2(distance / width + 1),
 * clamped. Progress along the path is the minimum-jerk curve 10t³ − 15t⁴ + 6t⁵, which starts and ends at rest
 * (that is the settle) and never goes back. A slight arc bends the path sideways and is zero at both ends.
 */
const FITTS_A_MS = 90, FITTS_B_MS = 150, MIN_MS = 120, MAX_MS = 900;
export const FRAME_MS = 33;
export const FADE_MS = 160;
const ARC_FRACTION = 0.06, ARC_MAX_PX = 40;
/** The cursor stays at its target this long after arriving, so a person sees where it landed. */
export const HOLD_MS = 400;

const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

/** Minimum-jerk progress for t in [0, 1]: 0 at 0, 1 at 1, never decreasing. */
export function minJerk(t) {
    const u = Math.min(1, Math.max(0, t));
    return u * u * u * (10 - 15 * u + 6 * u * u);
}

/** How long a human takes to aim at a target `width` pixels wide, `distance` pixels away. 0 for no distance. */
export function aimDurationMs(distance, targetWidth = 24) {
    if (!(distance > 0))
        return 0;
    const w = Math.max(1, targetWidth);
    return Math.round(Math.min(MAX_MS, Math.max(MIN_MS, FITTS_A_MS + FITTS_B_MS * Math.log2(distance / w + 1))));
}

/** The cursor's point at time fraction t of a move from `from` to `to`. Exact at both ends. */
export function pointAt(from, to, t) {
    if (t <= 0)
        return { x: from.x, y: from.y };
    if (t >= 1)
        return { x: to.x, y: to.y };
    const s = minJerk(t), d = dist(from, to);
    if (d === 0)
        return { x: to.x, y: to.y };
    // The arc is perpendicular to the line; its side follows the direction, so a path has one steady bend.
    const side = to.x >= from.x ? 1 : -1, bend = Math.min(ARC_MAX_PX, d * ARC_FRACTION) * side * Math.sin(Math.PI * s);
    const nx = -(to.y - from.y) / d, ny = (to.x - from.x) / d;
    return { x: from.x + (to.x - from.x) * s + nx * bend, y: from.y + (to.y - from.y) * s + ny * bend };
}

/**
 * The frames to draw: [{ at (ms from the start), x, y, opacity }]. With reduced motion (or no start point) the cursor
 * jumps to the target and fades: no travel. The last moving frame is the target exactly.
 */
export function cursorFrames(from, to, { targetWidth = 24, reducedMotion = false, frameMs = FRAME_MS } = {}) {
    if (reducedMotion || !from)
        return [{ at: 0, x: to.x, y: to.y, opacity: 1 }, { at: HOLD_MS, x: to.x, y: to.y, opacity: 1 }, { at: HOLD_MS + FADE_MS, x: to.x, y: to.y, opacity: 0 }];
    const total = aimDurationMs(dist(from, to), targetWidth), n = Math.max(1, Math.ceil(total / frameMs)), frames = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n, p = pointAt(from, to, t);
        frames.push({ at: Math.round(total * t), x: p.x, y: p.y, opacity: 1 });
    }
    frames.push({ at: total + HOLD_MS, x: to.x, y: to.y, opacity: 1 });
    return frames;
}

const r1 = n => Math.round(n * 10) / 10;
/** The SVG of the cursor (an arrow with its tip at the point) over a frame of width × height. */
export function cursorSvg({ x, y, opacity = 1 }, { width, height }) {
    const o = Math.min(1, Math.max(0, Number(opacity) || 0));
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${r1(width)}" height="${r1(height)}" viewBox="0 0 ${r1(width)} ${r1(height)}" preserveAspectRatio="none"><g opacity="${o}" transform="translate(${r1(x)} ${r1(y)})"><path d="M 0 0 L 0 20 L 5 15.5 L 9 24 L 12.5 22.5 L 8.5 14 L 15 14 Z" fill="#ffffff" stroke="#111111" stroke-width="1.5" stroke-linejoin="round"/></g></svg>`;
}

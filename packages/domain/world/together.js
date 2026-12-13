/**
 * Together (docs/matrix/together.md): the pure rules of people in one place of the Matrix at once. Nothing here reads a
 * socket, a file or a clock.
 *
 *   cellOf(lat, lon)                  the place's cell: a Web Mercator tile at CELL_ZOOM, about 4.9 km at the equator
 *   cellsOfInterest(lat, lon)         the four cells a walker listens to: its own and the three nearest its corner
 *   walkerFrame(raw)                  what one walker shows the others, clamped: where it is, its body's pose, its mode
 *   visibility(raw)                   hidden (the default), party (the people of its shared session), everyone
 *   mayShow(from, to)                 whether `to` may see `from`: visible to it, and neither blocks the other
 *   chatLine(raw), emote(raw)         a line of chat and an emote, clamped
 *   interestRadius(distances, k)      how far a crowded member sees: the distance of its k-th nearest
 *   followSteer(me, leader)           the `steer` goal that walks a follower after its leader
 *
 * Why cells. One room for the whole Earth would pass every frame to everyone. A room is one cell, and a walker speaks
 * only in its own cell. It listens to four cells, so a walker within half a cell sees every walker near it, also one
 * across a cell's edge. Why the walker's bodies and not a gait clock: the others draw the person as the walker is in
 * its own simulation, the same skinned model posed by the same bodies (docs/fpv-walker.md decision 1), never a puppet.
 *
 * No precise place of a real person is in a frame. A frame is where a person's walker is in the Matrix, which the
 * person moves with the keys; nothing reads a device's location. A hidden walker sends no frame at all.
 */

export const CELL_ZOOM = 13;
export const VISIBILITY = Object.freeze(['hidden', 'party', 'everyone']);
export const EMOTES = Object.freeze(['wave', 'cheer', 'clap', 'bow', 'point', 'dance', 'laugh', 'heart']);
/** A walker's bodies in a frame, at most, and how far one may be from its place (m). */
export const MAX_BODIES = 24;
const BODY_REACH_M = 3;
export const CHAT_MAX = 280;
const R = 6371008.8;

const fin = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** The cell of a place: { z, x, y, key } (key `z/x/y`). Latitudes past Web Mercator's ±85.0511° fall in its edge rows. */
export function cellOf(lat, lon, z = CELL_ZOOM) {
    const n = 2 ** z, la = clamp(lat, -85.05112878, 85.05112878) * Math.PI / 180;
    const fx = ((((lon + 180) % 360) + 360) % 360) / 360 * n;
    const fy = (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * n;
    const x = Math.min(n - 1, Math.floor(fx)), y = clamp(Math.floor(fy), 0, n - 1);
    return { z, x, y, key: `${z}/${x}/${y}`, fx: fx - x, fy: fy - y };
}

/** A cell's key `z/x/y` read back, or null when it is not one. */
export function cellKey(text) {
    const m = /^(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/.exec(String(text ?? ''));
    if (!m) return null;
    const z = +m[1], x = +m[2], y = +m[3], n = 2 ** z;
    return z === CELL_ZOOM && x < n && y < n ? { z, x, y, key: `${z}/${x}/${y}` } : null;
}

/** The four cells a walker at a place listens to: its own first, then the three that meet at its nearest corner. */
export function cellsOfInterest(lat, lon) {
    const c = cellOf(lat, lon), n = 2 ** c.z;
    const dx = c.fx < 0.5 ? -1 : 1, dy = c.fy < 0.5 ? -1 : 1;
    const out = [c.key];
    for (const [ax, ay] of [[dx, 0], [0, dy], [dx, dy]]) {
        const x = (c.x + ax + n) % n, y = c.y + ay;
        if (y >= 0 && y < n && !out.includes(`${c.z}/${x}/${y}`)) out.push(`${c.z}/${x}/${y}`);
    }
    return out;
}

/** The distance between two places (m), on the sphere: rooms are kilometres wide, so the ellipsoid is not needed. */
export function distanceM(a, b) {
    const p1 = a[0] * Math.PI / 180, p2 = b[0] * Math.PI / 180, dp = p2 - p1, dl = (b[1] - a[1]) * Math.PI / 180;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The offset of `b` from `a` (m east, m north), flat: good to a metre within a few kilometres. */
export function offsetM(a, b) {
    const k = Math.PI / 180;
    return [(b[1] - a[1]) * k * R * Math.cos(((a[0] + b[0]) / 2) * k), (b[0] - a[0]) * k * R];
}

export const visibility = raw => (VISIBILITY.includes(raw) ? raw : 'hidden');

/**
 * The walk's eye over the one visibility (docs/matrix/together.md § one Show or Hide): hidden turns to the last visible
 * choice (`lastShown`, Friends or Everyone; Everyone when none was made), any visible choice turns to hidden.
 */
export const eyeToggle = (visible, lastShown) => (visibility(visible) !== 'hidden' ? 'hidden' : lastShown === 'party' ? 'party' : 'everyone');

/**
 * What one walker shows the others, from whatever a page sent, or null when it says nothing usable:
 *   at      [lat°, lon°, h m]: the walker's pelvis (a flyer's eye) in the Matrix
 *   yaw     rad about up, from east (the steer goal's heading); pitch rad, positive down
 *   mode    'walk' (its walker) or 'fly' (its camera, which has no body)
 *   bodies  up to 24 [name, de, dn, du, qx, qy, qz, qw]: each body of the walker, its offset from `at` (m, east north
 *           up) and its turn; a name is the body's id after the walker's unit (`pelvis`, `foot-l`)
 *   look    the look the person chose for their walker (a name of the avatar's looks), or none
 */
export function walkerFrame(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.at)) return null;
    const lat = fin(raw.at[0]), lon = fin(raw.at[1]), h = fin(raw.at[2]) ?? 0;
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    const out = { at: [round(lat, 7), round(lon, 7), round(clamp(h, -500, 20000), 2)], yaw: round(fin(raw.yaw) ?? 0, 3), pitch: round(clamp(fin(raw.pitch) ?? 0, -1.6, 1.6), 3), mode: raw.mode === 'fly' ? 'fly' : 'walk' };
    if (out.mode === 'walk' && Array.isArray(raw.bodies)) {
        const bodies = [];
        for (const b of raw.bodies.slice(0, MAX_BODIES)) {
            if (!Array.isArray(b) || typeof b[0] !== 'string' || !/^[a-z0-9-]{1,24}$/.test(b[0])) continue;
            const v = b.slice(1, 8).map(fin);
            if (v.length !== 7 || v.some(x => x === null) || v.slice(0, 3).some(x => Math.abs(x) > BODY_REACH_M)) continue;
            const q = v.slice(3), n = Math.hypot(...q);
            if (n < 1e-6) continue;
            bodies.push([b[0], ...v.slice(0, 3).map(x => round(x, 3)), ...q.map(x => round(x / n, 4))]);
        }
        if (bodies.length) out.bodies = bodies;
    }
    if (typeof raw.look === 'string' && /^[\w-]{1,40}$/.test(raw.look)) out.look = raw.look;
    return out;
}

/** A line of chat: its text with control characters gone and spaces folded, at most CHAT_MAX characters, or null. */
export function chatLine(raw) {
    const text = String(typeof raw === 'string' ? raw : raw?.text ?? '').replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
    return text ? [...text].slice(0, CHAT_MAX).join('') : null;
}

export const emote = raw => (EMOTES.includes(raw) ? raw : null);

/**
 * Whether `to` may see `from` (each a member: { id, visibility, party, blocks: Set of ids }): never itself, never across
 * a block either way; else `everyone`, or `party` when both are in one shared session.
 */
export function mayShow(from, to) {
    if (!from || !to || from.id === to.id) return false;
    if (from.blocks?.has(to.id) || to.blocks?.has(from.id)) return false;
    const v = visibility(from.visibility);
    return v === 'everyone' || (v === 'party' && !!from.party && from.party === to.party);
}

/** How far a member sees when crowded: the distance of its k-th nearest visible walker, else everywhere. */
export function interestRadius(distances, k) {
    if (distances.length <= k) return Infinity;
    return [...distances].sort((a, b) => a - b)[k - 1];
}

/**
 * The steer goal that walks a follower after its leader (docs/fpv-walker.md § the steer goal): face the leader, walk
 * when farther than `near`, run when farther than `run`, stand within `near`. → { heading, forward, distance }.
 * A leader too far to walk to (`jump` m: another city) → null; the page moves the follower's view there instead.
 */
export function followSteer(me, leader, { near = 2.5, run = 15, jump = 400 } = {}) {
    if (!me?.at || !leader?.at) return null;
    const [e, n] = offsetM(me.at, leader.at), d = Math.hypot(e, n);
    if (d > jump) return null;
    return { heading: round(d > 0.01 ? Math.atan2(n, e) : fin(me.yaw) ?? 0, 3), forward: d <= near ? 0 : d <= run ? 0.7 : 1.6, distance: round(d, 2) };
}

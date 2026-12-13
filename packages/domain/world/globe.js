/**
 * The globe: an orthographic view of the Earth, the one map surface of entities that have a place (docs/formats.md §
 * simulations, entities: `at: [latitude, longitude]`). Pure: projection, great-circle arcs, graticule, hit testing and
 * a value scale. The workbench draws it (editors/globe-view.js). A globe is a surface of a scene or a run, never a
 * file of its own.
 */
const RAD = Math.PI / 180;
/** A view: the centre of the disc (`lat`, `lon`, degrees), its radius and centre in pixels. */
export const globeView = (over = {}) => ({ lat: 20, lon: 30, r: 200, cx: 200, cy: 200, ...over });
/**
 * Project [lat, lon] (degrees) onto the disc. Returns { x, y, front } where `front` is false on the far side (the point
 * is then hidden). Orthographic: the view from far away, the classic globe.
 */
export function project(lat, lon, v) {
    const phi = lat * RAD, lam = (lon - v.lon) * RAD, phi0 = v.lat * RAD;
    const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam);
    const x = Math.cos(phi) * Math.sin(lam), y = Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam);
    return { x: v.cx + v.r * x, y: v.cy - v.r * y, front: cosc >= 0 };
}
/** Points along the great circle from a to b ([lat, lon] each), `n` segments: an arc, not a straight chord. */
export function greatCircle(a, b, n = 32) {
    const toV = ([lat, lon]) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
    const p = toV(a), q = toV(b), dot = Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])), w = Math.acos(dot);
    if (w < 1e-9)
        return [a, b];
    const out = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n, s1 = Math.sin((1 - t) * w) / Math.sin(w), s2 = Math.sin(t * w) / Math.sin(w);
        const x = s1 * p[0] + s2 * q[0], y = s1 * p[1] + s2 * q[1], z = s1 * p[2] + s2 * q[2];
        out.push([Math.atan2(z, Math.hypot(x, y)) / RAD, Math.atan2(y, x) / RAD]);
    }
    return out;
}
/** The graticule: meridians every `step` degrees and parallels between ±80, as lists of [lat, lon]. */
export function graticule(step = 30) {
    const lines = [];
    for (let lon = -180; lon < 180; lon += step)
        lines.push(Array.from({ length: 33 }, (_, i) => [-80 + i * 5, lon]));
    for (let lat = -60; lat <= 60; lat += step)
        lines.push(Array.from({ length: 73 }, (_, i) => [lat, -180 + i * 5]));
    return lines;
}
/** Split a path of [lat, lon] into the runs of it on the front of the globe, projected: [[{x, y}]]. */
export function visibleRuns(path, v) {
    const runs = [];
    let cur = null;
    for (const [lat, lon] of path) {
        const p = project(lat, lon, v);
        if (p.front) {
            (cur ??= []).push(p);
        }
        else if (cur) {
            if (cur.length > 1)
                runs.push(cur);
            cur = null;
        }
    }
    if (cur && cur.length > 1)
        runs.push(cur);
    return runs;
}
/** The nearest visible node within `radius` pixels of (px, py): nodes are { id, lat, lon }. */
export function hitGlobe(nodes, v, px, py, radius = 12) {
    let best = null, bd = radius * radius;
    for (const n of nodes) {
        const p = project(n.lat, n.lon, v);
        if (!p.front)
            continue;
        const d = (p.x - px) ** 2 + (p.y - py) ** 2;
        if (d <= bd) {
            bd = d;
            best = n;
        }
    }
    return best;
}
/** Turn the view by a pointer drag of (dx, dy) pixels: longitude follows x, latitude y (clamped to ±85). */
export function dragView(v, dx, dy) {
    const k = 90 / Math.max(40, v.r);
    return { ...v, lon: ((v.lon - dx * k + 540) % 360) - 180, lat: Math.max(-85, Math.min(85, v.lat + dy * k)) };
}
/** The mean place of nodes with a place, to centre the view on: { lat, lon } (a vector mean, so it is right across the date line). */
export function centreOf(nodes) {
    let x = 0, y = 0, z = 0, n = 0;
    for (const p of nodes) {
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon))
            continue;
        x += Math.cos(p.lat * RAD) * Math.cos(p.lon * RAD);
        y += Math.cos(p.lat * RAD) * Math.sin(p.lon * RAD);
        z += Math.sin(p.lat * RAD);
        n++;
    }
    if (!n)
        return { lat: 20, lon: 30 };
    return { lat: Math.atan2(z, Math.hypot(x, y)) / RAD, lon: Math.atan2(y, x) / RAD };
}
/** A value's place on a scale from lo to hi, 0..1 (NaN and a flat scale are 0.5). */
export function scale01(value, lo, hi) {
    if (!Number.isFinite(value) || !(hi > lo))
        return 0.5;
    return Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
}

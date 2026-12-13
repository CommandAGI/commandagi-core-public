/**
 * The 2-D views of a running simulation (editors/sim.js): fields as heat maps (a diverging map for a signed field like
 * an electric field), particle sets as dots seen from the side or from above, a spiking population as a raster, an
 * optics bench with its rays, and state over time as charts. Canvas 2-D only; each view draws the newest frame it gets.
 */
import { starColor } from '../../../domain/world/sim-particles.js';
import { wavelengthRgb } from '../../../domain/world/sim-optics.js';
import { l10n } from '../i18n.js';
export const SERIES = ['#4c9be8', '#e8884c', '#5cc48a', '#c974d9', '#e2c04a', '#e05d5d'];
/** Heat colours: dark blue through orange to near white (a perceptual-ish ramp for a scalar). */
export function ramp(x) {
    const t = Math.max(0, Math.min(1, x)), stops = [[16, 22, 60], [58, 46, 132], [160, 52, 130], [232, 100, 70], [252, 190, 90], [255, 248, 210]], s = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(s)), f = s - i;
    return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
}
/** A signed field: blue below zero, white at zero, red above (symmetric about zero). */
function diverging(x) {
    const t = Math.max(-1, Math.min(1, x));
    return t < 0 ? [Math.round(255 * (1 + t * 0.85)), Math.round(255 * (1 + t * 0.6)), 255] : [255, Math.round(255 * (1 - t * 0.6)), Math.round(255 * (1 - t * 0.85))];
}
/** Draw a grid of nx by ny cells (row 0 at the bottom). Returns [lo, hi] of what it drew. `signed` uses the diverging map. */
export function drawHeat(canvas, u, nx, ny, { signed = false, mask = null } = {}) {
    if (canvas.width !== nx || canvas.height !== ny) {
        canvas.width = nx;
        canvas.height = ny;
        canvas.style.aspectRatio = `${nx} / ${ny}`;
    }
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < u.length; i++) {
        if (u[i] < lo)
            lo = u[i];
        if (u[i] > hi)
            hi = u[i];
    }
    if (!(hi - lo > 1e-300))
        hi = lo + 1e-300;
    const g = canvas.getContext('2d'), img = g.createImageData(nx, ny), span = hi - lo, amp = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i, c = mask?.[k] ? [70, 72, 78] : signed ? diverging(u[k] / amp) : ramp((u[k] - lo) / span), o = ((ny - 1 - j) * nx + i) * 4;
            img.data[o] = c[0];
            img.data[o + 1] = c[1];
            img.data[o + 2] = c[2];
            img.data[o + 3] = 255;
        }
    g.putImageData(img, 0, 0);
    return [lo, hi];
}
const fitCanvas = (canvas, height) => {
    const w = canvas.clientWidth || 300, h = height ?? (canvas.clientHeight || 200), dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
};
/** Lines of state over time: series [{ t: [], v: [] }]. */
export function drawSeries(canvas, series, t0, t1) {
    const { g, w, h: hgt } = fitCanvas(canvas, 110);
    g.clearRect(0, 0, w, hgt);
    const ink = getComputedStyle(canvas).color;
    let lo = Infinity, hi = -Infinity;
    for (const s of series)
        for (const v of s.v) {
            if (v < lo)
                lo = v;
            if (v > hi)
                hi = v;
        }
    if (!(hi > lo)) {
        lo -= 1;
        hi += 1;
    }
    const pad = 4, x = t => pad + (t - t0) / Math.max(1e-9, t1 - t0) * (w - 2 * pad), y = v => hgt - pad - (v - lo) / (hi - lo) * (hgt - 2 * pad);
    g.strokeStyle = ink;
    g.globalAlpha = .25;
    g.strokeRect(.5, .5, w - 1, hgt - 1);
    g.globalAlpha = 1;
    series.forEach((s, k) => { g.beginPath(); g.strokeStyle = SERIES[k % SERIES.length]; g.lineWidth = 1.5; s.v.forEach((v, i) => { const px = x(s.t[i]), py = y(v); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke(); });
    g.fillStyle = ink;
    g.font = '10px ui-monospace, monospace';
    g.fillText(hi.toPrecision(3), 6, 12);
    g.fillText(lo.toPrecision(3), 6, hgt - 6);
}
/** The plane in which to show a particle set: from the side (x, z) for things under gravity, from above (x, y) for a monolayer or a box of atoms. */
export const particlePlane = kind => kind === 'cells' || kind === 'molecular' ? 'xy' : 'xz';
/**
 * Particles as dots. `data` holds x y z s tag per particle from `at`. `view` keeps the bounds seen so far (they only grow,
 * so the picture does not jump). `spec` is the set's spec (for its kind, radius, colour, box). Pyro draws on black, in the
 * colour of each star's temperature and salt.
 */
export function drawParticles(canvas, data, at, count, spec, view) {
    const { g, w, h } = fitCanvas(canvas);
    const plane = particlePlane(spec.kind), ax = 0, ay = plane === 'xy' ? 1 : 2, dark = spec.kind === 'pyro';
    g.fillStyle = dark ? '#05060c' : getComputedStyle(canvas).backgroundColor || '#111';
    g.fillRect(0, 0, w, h);
    const b = view.bounds ??= spec.box ? [0, 0, spec.box[ax], spec.box[ay]] : [Infinity, Infinity, -Infinity, -Infinity];
    if (!spec.box)
        for (let i = 0; i < count; i++) {
            const o = at + 5 * i, px = data[o + ax], py = data[o + ay];
            if (px < b[0])
                b[0] = px;
            if (py < b[1])
                b[1] = py;
            if (px > b[2])
                b[2] = px;
            if (py > b[3])
                b[3] = py;
        }
    if (!(b[2] > b[0]) || !(b[3] > b[1]))
        return;
    const pad = 12, sx = (w - 2 * pad) / (b[2] - b[0]), sy = (h - 2 * pad) / (b[3] - b[1]), s = Math.min(sx, sy), ox = pad + ((w - 2 * pad) - s * (b[2] - b[0])) / 2, oy = pad + ((h - 2 * pad) - s * (b[3] - b[1])) / 2;
    const base = spec.color ?? { fluid: [0.3, 0.55, 0.95], granular: [0.86, 0.72, 0.45], cloth: [0.35, 0.6, 0.85], soft: [0.5, 0.85, 0.45], cells: [0.9, 0.55, 0.6], molecular: [0.6, 0.8, 1] }[spec.kind] ?? [0.8, 0.8, 0.8];
    const rad = r => Math.max(1, r * s);
    if (dark)
        g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
        const o = at + 5 * i, px = ox + (data[o + ax] - b[0]) * s, py = h - (oy + (data[o + ay] - b[1]) * s), sc = data[o + 3], tag = data[o + 4];
        let rgb = base, r = rad(spec.kind === 'cells' ? sc : spec.radius), alpha = 1;
        if (dark) {
            if (tag < 0) {
                rgb = [1, 0.8, 0.5];
                r = 1.5;
            }
            else {
                const c = starColor(sc, tag);
                rgb = c.rgb;
                alpha = Math.max(0.15, c.brightness);
                r = 1.5 + 2 * c.brightness;
            }
        }
        else if (spec.kind === 'cells')
            rgb = [[0.9, 0.55, 0.6], [0.55, 0.75, 0.95], [0.6, 0.9, 0.6], [0.95, 0.8, 0.45], [0.8, 0.6, 0.95]][Math.abs(Math.round(tag)) % 5];
        else if (spec.kind === 'molecular')
            rgb = ramp(Math.min(1, sc / 300)).map(v => v / 255);
        g.globalAlpha = alpha;
        g.fillStyle = `rgb(${rgb.map(v => Math.round(Math.min(1, v) * 255)).join(',')})`;
        g.beginPath();
        g.arc(px, py, Math.min(r, 40), 0, 2 * Math.PI);
        g.fill();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = dark ? '#aab' : getComputedStyle(canvas).color;
    g.font = '10px ui-monospace, monospace';
    g.fillText(plane === 'xy' ? l10n('workbench.ui.top-view-count-across', 'Top view (x, y) · {count} · {size} across', { count, size: fmtLen(b[2] - b[0]) }) : l10n('workbench.ui.side-view-count-across', 'Side view (x, z) · {count} · {size} across', { count, size: fmtLen(b[2] - b[0]) }), 6, 12);
}
const fmtLen = m => m >= 1 ? `${m.toPrecision(3)} m` : m >= 1e-3 ? `${(m * 1e3).toPrecision(3)} mm` : m >= 1e-6 ? `${(m * 1e6).toPrecision(3)} um` : `${(m * 1e9).toPrecision(3)} nm`;
/** A spiking population's raster: one row per neuron, a tick at each spike in the last `window` seconds. `hist` is [{ t, n }]. */
export function drawRaster(canvas, hist, count, tNow, window = 1) {
    const { g, w, h } = fitCanvas(canvas, 160);
    g.clearRect(0, 0, w, h);
    const ink = getComputedStyle(canvas).color;
    g.strokeStyle = ink;
    g.globalAlpha = .25;
    g.strokeRect(.5, .5, w - 1, h - 1);
    g.globalAlpha = 1;
    g.fillStyle = SERIES[0];
    for (const s of hist) {
        const x = (s.t - (tNow - window)) / window * w;
        if (x < 0)
            continue;
        g.fillRect(x, (1 - (s.n + 1) / count) * h, 1.5, Math.max(1, h / count));
    }
    g.fillStyle = ink;
    g.font = '10px ui-monospace, monospace';
    g.fillText(l10n('workbench.ui.count-neurons-last-window-s', '{count} neurons · last {window} s', { count, window }), 6, 12);
}
/**
 * An optics bench: its elements, its rays in their colours and each detector's reading. `view` is the engine's
 * opticsView entry. A 3-D bench arrives as its x-y view (world/sim-optics.js `paths`), so it is drawn from above.
 */
export function drawOptics(canvas, view, detectorBins) {
    const { g, w, h } = fitCanvas(canvas);
    g.fillStyle = '#0b0d14';
    g.fillRect(0, 0, w, h);
    const pts = [];
    for (const e of view.geometry)
        pts.push(...(e.points ?? [e.from, e.to]));
    const seg = view.segments;
    for (let i = 0; i < seg.length; i += 4)
        pts.push([seg[i], seg[i + 1]]);
    const finitePts = pts.filter(p => Math.abs(p[0]) < 50 && Math.abs(p[1]) < 50);
    if (!finitePts.length)
        return;
    let x0 = Math.min(...view.geometry.flatMap(e => (e.points ?? [e.from, e.to]).map(p => p[0]))), x1 = Math.max(...view.geometry.flatMap(e => (e.points ?? [e.from, e.to]).map(p => p[0]))), y0 = Math.min(...view.geometry.flatMap(e => (e.points ?? [e.from, e.to]).map(p => p[1]))), y1 = Math.max(...view.geometry.flatMap(e => (e.points ?? [e.from, e.to]).map(p => p[1])));
    for (let i = 0; i < seg.length; i += 4) {
        x0 = Math.min(x0, seg[i]);
        y0 = Math.min(y0, seg[i + 1]);
    }
    const span = Math.max(x1 - x0, y1 - y0) || 1;
    x0 -= span * 0.05;
    y0 -= span * 0.05;
    x1 += span * 0.05;
    y1 += span * 0.05;
    const s = Math.min(w / (x1 - x0), h / (y1 - y0)), X = x => (x - x0) * s + (w - (x1 - x0) * s) / 2, Y = y => h - ((y - y0) * s + (h - (y1 - y0) * s) / 2);
    g.globalCompositeOperation = 'lighter';
    g.lineWidth = 1;
    for (let i = 0, k = 0; i < seg.length; i += 4, k++) {
        const c = wavelengthRgb(view.wavelengths[k]);
        g.strokeStyle = `rgba(${c.map(v => Math.round(v * 255)).join(',')},0.7)`;
        g.beginPath();
        g.moveTo(X(seg[i]), Y(seg[i + 1]));
        g.lineTo(X(seg[i + 2]), Y(seg[i + 3]));
        g.stroke();
    }
    g.globalCompositeOperation = 'source-over';
    for (const e of view.geometry) {
        if (e.type === 'glass') {
            g.fillStyle = 'rgba(140,190,255,0.18)';
            g.strokeStyle = 'rgba(160,200,255,0.8)';
            g.beginPath();
            e.points.forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])));
            g.closePath();
            g.fill();
            g.stroke();
            continue;
        }
        g.strokeStyle = e.type === 'lens' ? '#9fd4ff' : e.type === 'mirror' ? '#dddddd' : e.type === 'detector' ? '#ffb347' : '#666';
        g.lineWidth = e.type === 'lens' ? 3 : 2;
        g.beginPath();
        g.moveTo(X(e.from[0]), Y(e.from[1]));
        g.lineTo(X(e.to[0]), Y(e.to[1]));
        g.stroke();
    }
    // Each detector's irradiance as bars along it.
    for (const e of view.geometry.filter(x => x.type === 'detector')) {
        const bins = detectorBins?.[e.id];
        if (!bins?.length)
            continue;
        const max = Math.max(...bins) || 1, dx = (e.to[0] - e.from[0]) / bins.length, dy = (e.to[1] - e.from[1]) / bins.length, len = Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1]), nx = (e.to[1] - e.from[1]) / len, ny = -(e.to[0] - e.from[0]) / len;
        g.fillStyle = 'rgba(255,179,71,0.8)';
        bins.forEach((v, i) => {
            const cx = e.from[0] + dx * (i + 0.5), cy = e.from[1] + dy * (i + 0.5), l = v / max * span * 0.12;
            g.beginPath();
            g.moveTo(X(cx), Y(cy));
            g.lineTo(X(cx + nx * l), Y(cy + ny * l));
            g.strokeStyle = 'rgba(255,179,71,0.9)';
            g.lineWidth = Math.max(1, Math.hypot(dx, dy) * s * 0.8);
            g.stroke();
        });
    }
    g.fillStyle = '#aab';
    g.font = '10px ui-monospace, monospace';
    g.fillText(l10n('workbench.ui.id-ray-segments-across', '{id} · {count} ray segments · {size} across', { id: view.id, count: seg.length / 4, size: fmtLen(span) }), 6, 12);
}

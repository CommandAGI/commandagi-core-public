/**
 * The globe surface: entities with a place, drawn on an orthographic Earth with NASA Blue Marble shaded relief and
 * ocean bathymetry, solar specular water reflection, Rayleigh atmospheric limb glow, luminous great-circle flow arcs
 * and collision-free leader-line callouts. One drawing, two hosts: the simulation editor (a running scene's entities,
 * live) and the graph explorer (a scene and a recorded run, or any graph whose nodes carry `lat`/`lon`).
 * Canvas 2-D; the projection is packages/domain/world/globe.js, the country polygons editors/land.js.
 */
import { project, greatCircle, graticule, visibleRuns, hitGlobe, dragView, centreOf, scale01, globeView } from '../../../domain/world/globe.js';
import { ramp } from './sim-views.js';
import { countries } from './land.js';
import { l10n } from '../i18n.js';
import { attachTrackpadGestures } from '../trackpad.js';

const token = (name, fallback) => { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v ? `hsl(${v})` : fallback; };
const rgb = c => `rgb(${c[0]},${c[1]},${c[2]})`;
const GRATICULE = graticule(30);
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const EARTH_DAY_ADDR = 'cloud://home/user-commandagi/assets/matrix/earth/day-2k.jpg';
const EARTH_DAY_LOCAL = new URL('./earth-day.jpg', import.meta.url).href;
const fmt = v => (!Number.isFinite(v) ? '–' : Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(2) : String(Number(v.toPrecision(3))));

/** Shared NASA Blue Marble plate-carrée pixel buffer (1024 × 512), decoded once per page for fast 60 fps orthographic reprojection. */
let earthTex = null;
let earthPromise = null;
function loadEarthTexture(readAddress, onReady) {
    if (earthTex)
        return earthTex;
    if (!earthPromise) {
        const readBlob = async () => {
            try {
                const res = await fetch(EARTH_DAY_LOCAL);
                if (res.ok)
                    return await res.blob();
            }
            catch { }
            if (readAddress) {
                const bytes = await readAddress(EARTH_DAY_ADDR).catch(() => null);
                if (bytes && bytes.length)
                    return new Blob([bytes], { type: 'image/jpeg' });
            }
            return null;
        };
        earthPromise = readBlob()
            .then(async blob => {
                if (!blob)
                    return null;
                const bmp = await createImageBitmap(blob);
                const tw = 1024, th = 512;
                const oc = document.createElement('canvas');
                oc.width = tw;
                oc.height = th;
                const og = oc.getContext('2d', { willReadFrequently: true });
                og.drawImage(bmp, 0, 0, tw, th);
                bmp.close?.();
                earthTex = { w: tw, h: th, data: og.getImageData(0, 0, tw, th).data };
                return earthTex;
            })
            .catch(() => null);
    }
    earthPromise.then(tex => { if (tex) onReady(); });
    return null;
}

/** A country's rings' bounding box [south, west, north, east]: the cheap test before its rings are walked. */
const box = rings => {
    let s = 90, w = 180, n = -90, e = -180;
    for (const ring of rings)
        for (const [lat, lon] of ring) {
            if (lat < s) s = lat;
            if (lat > n) n = lat;
            if (lon < w) w = lon;
            if (lon > e) e = lon;
        }
    return [s, w, n, e];
};
/** Whether [lat, lon] is inside one ring (ray casting, the ring's coordinates in degrees). */
function inRing(lat, lon, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ai, bi] = ring[i], [aj, bj] = ring[j];
        if ((bi > lon) !== (bj > lon) && lat < (aj - ai) * (lon - bi) / (bj - bi) + ai)
            inside = !inside;
    }
    return inside;
}
/** The countries (decoded once): { id, name, rings, box }, each ring [lat, lon]. */
let shaped = null;
const countryData = () => shaped ??= countries().map(c => ({ ...c, box: box(c.rings) }));
/** The country holding [lat, lon] (the first whose outline contains it; a country with holes keeps its outer ring). */
export function countryAt(lat, lon) {
    for (const c of countryData()) {
        const [s, w, n, e] = c.box;
        if (lat < s || lat > n || lon < w || lon > e)
            continue;
        if (c.rings.some(ring => inRing(lat, lon, ring)))
            return c;
    }
    return null;
}
/** Whether two 2-D segments [a,b] and [c,d] cross (strict interior intersection, to avoid crossing leader lines). */
function segCross(a, b, c, d) {
    const ccw = (p, q, r) => (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0]);
    return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}
/** Rounded rectangle path helper (compatible with all Canvas 2-D implementations). */
function roundRect(g, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
}
/** Closest point on a box [x0, y0, x1, y1] to (px, py), for clean leader-line attachment. */
function anchorOnBox(b, px, py) {
    const cx = Math.max(b[0], Math.min(b[2], px));
    const cy = Math.max(b[1], Math.min(b[3], py));
    if (cx > b[0] && cx < b[2] && cy > b[1] && cy < b[3]) {
        const dl = cx - b[0], dr = b[2] - cx, dt = cy - b[1], db = b[3] - cy;
        const m = Math.min(dl, dr, dt, db);
        if (m === dl) return [b[0], cy];
        if (m === dr) return [b[2], cy];
        if (m === dt) return [cx, b[1]];
        return [cx, b[3]];
    }
    return [cx, cy];
}

/**
 * Rasterize the NASA Blue Marble orthographic hemisphere into `buf` with solar illumination, ocean bathymetry,
 * specular solar water glint, topographic relief contrast and Rayleigh blue/gold atmospheric Fresnel limb scattering.
 */
function renderEarthDisk(buf, tex, latDeg, lonDeg, dark) {
    const S = buf.width, half = S * 0.5, invR = 1 / (half - 1);
    const phi0 = latDeg * RAD, sinPhi0 = Math.sin(phi0), cosPhi0 = Math.cos(phi0);
    const tw = tex.w, th = tex.h, src = tex.data, dst = buf.data;
    // Directional sunlight from upper-left front, giving spherical modeling + subtle specular ocean highlight.
    const sx = -0.36, sy = 0.34, sz = 0.87;
    // Half-vector between sun and viewer (0,0,1) for Blinn-Phong specular reflection on water.
    const hLen = Math.hypot(sx, sy, sz + 1);
    const hx = sx / hLen, hy = sy / hLen, hz = (sz + 1) / hLen;

    for (let py = 0; py < S; py++) {
        const ny = (half - py) * invR;
        const ny2 = ny * ny;
        const row = py * S * 4;
        for (let px = 0; px < S; px++) {
            const nx = (px - half) * invR;
            const rho2 = nx * nx + ny2;
            const o = row + px * 4;
            if (rho2 > 1) {
                dst[o + 3] = 0;
                continue;
            }
            const nz = Math.sqrt(1 - rho2);
            const sinPhi = Math.max(-1, Math.min(1, nz * sinPhi0 + ny * cosPhi0));
            const phi = Math.asin(sinPhi);
            const lam = Math.atan2(nx, nz * cosPhi0 - ny * sinPhi0);
            let lon = lonDeg + lam * DEG;
            lon = ((lon + 180) % 360 + 360) % 360;
            const u = Math.min(tw - 1, (lon / 360 * tw) | 0);
            const v = Math.min(th - 1, ((0.5 - phi / Math.PI) * th) | 0);
            const si = (v * tw + u) * 4;
            let r = src[si], g = src[si + 1], b = src[si + 2];

            // Spherical solar diffuse lighting + gentle ambient sky fill.
            const ndotl = Math.max(0, nx * sx + ny * sy + nz * sz);
            const diff = dark ? (0.3 + 0.78 * ndotl) : (0.44 + 0.64 * ndotl);

            // Detect ocean bathymetry pixels vs continental terrain in NASA Blue Marble.
            const isWater = (b > r + 14 && b > g + 3) || (b > r + 8 && r < 45 && g < 65);
            if (isWater) {
                // Preserve real bathymetry shelf ridges while toning ocean into sleek deep slate-ocean (keeping sat < 18).
                const bathy = (r * 0.2 + g * 0.45 + b * 0.35);
                const ndoth = Math.max(0, nx * hx + ny * hy + nz * hz);
                const spec = Math.pow(ndoth, 24) * (dark ? 78 : 64);
                const baseR = (dark ? 16 : 24) + bathy * 0.44;
                const baseG = (dark ? 22 : 31) + bathy * 0.49;
                const baseB = (dark ? 30 : 39) + bathy * 0.54;
                r = baseR * diff + spec * 0.96;
                g = baseG * diff + spec * 0.98;
                b = baseB * diff + spec;
            }
            else {
                // Continental terrain: keep crisp NASA shaded mountain relief, deserts, vegetation and coastlines.
                const boost = dark ? 0.94 : 1.06;
                r = r * diff * boost;
                g = g * diff * boost;
                b = b * diff * boost;
            }

            // Rayleigh blue & warm-gold atmospheric Fresnel scattering along the Earth's curved horizon limb.
            const oneMinusN = 1 - nz;
            const fresnel = oneMinusN * oneMinusN * oneMinusN;
            if (fresnel > 0.004) {
                const sunEdge = Math.max(0, ndotl);
                const ray = fresnel * (0.35 + 0.85 * sunEdge);
                // Cool Rayleigh sky-blue limb with subtle warm gold solar scatter on the sunlit upper-left horizon.
                const gold = fresnel * Math.pow(sunEdge, 2) * 0.35;
                r += ray * 56 + gold * 125;
                g += ray * 112 + gold * 92;
                b += ray * 190 + gold * 28;
            }

            // Crisp soft edge anti-aliasing over the last pixel of the horizon.
            const edgeA = rho2 > 0.985 ? Math.max(0, Math.min(1, (1 - rho2) / 0.015)) : 1;
            dst[o] = r < 0 ? 0 : r > 255 ? 255 : r;
            dst[o + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
            dst[o + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
            dst[o + 3] = (edgeA * 255) | 0;
        }
    }
}

/**
 * Mount a globe on `canvas`. A click calls `onPick(node | null)`. Returns { draw(model), view(), setView(v) }.
 * model: { nodes: [{ id, label, lat, lon, value?, boundary? }], edges: [{ from: [lat, lon], to: [lat, lon], value?, id? }],
 *          lo?, hi? (the value scale; default the nodes' range), selected?: id }
 */
export function mountGlobe(canvas, { onPick = () => { }, view: start = null, onView = () => { }, readAddress = null } = {}) {
    let view = globeView(start ?? {}), model = { nodes: [], edges: [] }, zoom = start?.zoom ?? 1, centred = !!start, drag = null;
    // What the last drawing drew, for the read-only automation hook (a browser check).
    const facts = { countries: 0, labels: 0, front: 0, choropleth: [], at: null };
    // The disc's offset from the canvas centre: shift-drag moves it, and it is kept with the view (onView).
    let pan = { x: Number(start?.pan?.x) || 0, y: Number(start?.pan?.y) || 0 };
    // Offscreen raster cache for the orthographic NASA Blue Marble sphere (re-rasterized only when lat/lon/theme changes).
    const EARTH_RES = 520;
    const earthCanvas = document.createElement('canvas');
    earthCanvas.width = EARTH_RES;
    earthCanvas.height = EARTH_RES;
    const earthCtx = earthCanvas.getContext('2d');
    const earthBuf = earthCtx.createImageData(EARTH_RES, EARTH_RES);
    let earthKey = '';

    const size = () => ({ w: canvas.clientWidth || 300, h: canvas.clientHeight || 300 });
    canvas.title = l10n('workbench.ui.drag-to-turn-the-earth-shift-drag', 'Drag to turn the Earth · shift-drag to pan · scroll to zoom');

    function draw(next = model) {
        model = next;
        const placed = model.nodes.filter(n => Number.isFinite(n.lat) && Number.isFinite(n.lon));
        if (!centred && placed.length) {
            const c = centreOf(placed);
            view = { ...view, lat: Math.max(-60, Math.min(60, c.lat)), lon: c.lon };
            centred = true;
        }
        const { w, h } = size(), dpr = Math.min(2, window.devicePixelRatio || 1);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        const g = canvas.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        view = { ...view, cx: w / 2 + pan.x, cy: h / 2 + pan.y, r: Math.max(40, Math.min(w, h) * 0.45 * zoom) };
        const dark = document.documentElement.dataset.theme === 'dark';
        const text = token('--text-1', dark ? '#f2f4f7' : '#14181f');
        const dim = token('--text-3', dark ? '#9098a6' : '#65707d');
        const brand = token('--brand', '#f2bd3d');
        const tex = loadEarthTexture(readAddress, () => draw());

        // The value scale, and the country each placed entity is in: its country is filled with its colour (a choropleth).
        const values = placed.map(n => n.value).filter(Number.isFinite), lo = model.lo ?? Math.min(...values), hi = model.hi ?? Math.max(...values);
        const tone = new Map();
        for (const n of placed)
            if (Number.isFinite(n.value)) {
                const c = countryAt(n.lat, n.lon);
                if (c)
                    tone.set(c.id, rgb(ramp(0.15 + 0.8 * scale01(n.value, lo, hi))));
            }

        // Atmospheric Rayleigh blue & warm-gold outer limb glow around the Earth.
        const halo = g.createRadialGradient(
            view.cx - view.r * 0.1, view.cy - view.r * 0.1, view.r * 0.92,
            view.cx, view.cy, view.r * 1.12,
        );
        if (dark) {
            halo.addColorStop(0, 'rgba(92, 162, 245, 0.42)');
            halo.addColorStop(0.38, 'rgba(72, 138, 224, 0.22)');
            halo.addColorStop(0.72, 'rgba(215, 168, 82, 0.07)');
            halo.addColorStop(1, 'rgba(72, 138, 224, 0)');
        }
        else {
            halo.addColorStop(0, 'rgba(74, 136, 212, 0.34)');
            halo.addColorStop(0.4, 'rgba(96, 152, 218, 0.16)');
            halo.addColorStop(0.74, 'rgba(205, 162, 86, 0.06)');
            halo.addColorStop(1, 'rgba(96, 152, 218, 0)');
        }
        g.beginPath();
        g.arc(view.cx, view.cy, view.r * 1.12, 0, Math.PI * 2);
        g.fillStyle = halo;
        g.fill();

        // Draw the Earth sphere: real NASA Blue Marble shaded relief + bathymetry when loaded, sleek shaded ocean fallback.
        if (tex) {
            const key = `${view.lat.toFixed(2)}:${view.lon.toFixed(2)}:${dark ? 1 : 0}`;
            if (key !== earthKey) {
                renderEarthDisk(earthBuf, tex, view.lat, view.lon, dark);
                earthCtx.putImageData(earthBuf, 0, 0);
                earthKey = key;
            }
            g.drawImage(earthCanvas, view.cx - view.r, view.cy - view.r, view.r * 2, view.r * 2);
        }
        else {
            const ocean = g.createRadialGradient(
                view.cx - view.r * 0.28, view.cy - view.r * 0.28, view.r * 0.06,
                view.cx, view.cy, view.r * 1.02,
            );
            ocean.addColorStop(0, dark ? '#242a32' : '#323a44');
            ocean.addColorStop(0.72, dark ? '#161b21' : '#222830');
            ocean.addColorStop(1, dark ? '#0b0e12' : '#14181e');
            g.beginPath();
            g.arc(view.cx, view.cy, view.r, 0, Math.PI * 2);
            g.fillStyle = ocean;
            g.fill();
        }

        g.save();
        g.beginPath();
        g.arc(view.cx, view.cy, view.r, 0, Math.PI * 2);
        g.clip();

        // Delicate navigation graticule over the globe.
        g.strokeStyle = 'rgba(205, 224, 245, 0.2)';
        g.lineWidth = 0.65;
        for (const path of GRATICULE)
            for (const run of visibleRuns(path, view)) {
                g.beginPath();
                run.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
                g.stroke();
            }

        // Countries: Natural Earth admin-0 outlines; valued entities get luminous translucent choropleth tinting over
        // real NASA satellite topography so mountains & coastlines remain visible while data intensity reads clearly.
        const landFallback = dark ? '#363c44' : '#4a525c';
        const borderStroke = tex ? 'rgba(225, 236, 248, 0.24)' : 'rgba(180, 194, 210, 0.34)';
        const activeBorder = 'rgba(255, 245, 220, 0.58)';
        let filled = 0;
        for (const c of countryData()) {
            const fill = tone.get(c.id), whole = [], cut = [];
            for (const ring of c.rings) {
                const runs = visibleRuns(ring, view);
                if (!runs.length)
                    continue;
                if (runs.length === 1 && runs[0].length === ring.length)
                    whole.push(runs[0]);
                else
                    cut.push(...runs);
            }
            if (whole.length) {
                g.beginPath();
                for (const ring of whole) {
                    ring.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
                    g.closePath();
                }
                if (fill) {
                    g.save();
                    g.globalAlpha = tex ? 0.46 : 0.85;
                    g.fillStyle = fill;
                    g.fill('evenodd');
                    g.restore();
                }
                else if (!tex) {
                    g.fillStyle = landFallback;
                    g.fill('evenodd');
                }
                g.strokeStyle = fill ? activeBorder : borderStroke;
                g.lineWidth = fill ? 1.0 : 0.65;
                g.stroke();
                filled++;
            }
            if (cut.length) {
                g.beginPath();
                for (const run of cut) {
                    g.moveTo(run[0].x, run[0].y);
                    for (let i = 1; i < run.length; i++)
                        g.lineTo(run[i].x, run[i].y);
                }
                g.strokeStyle = borderStroke;
                g.lineWidth = 0.65;
                g.stroke();
            }
        }

        // Subtle solar rim sheen across the atmosphere horizon (unifies satellite relief & choropleth overlays).
        const rim = g.createRadialGradient(view.cx, view.cy, view.r * 0.78, view.cx, view.cy, view.r);
        rim.addColorStop(0, 'rgba(0,0,0,0)');
        rim.addColorStop(0.84, 'rgba(65, 132, 215, 0.08)');
        rim.addColorStop(1, 'rgba(130, 192, 255, 0.28)');
        g.beginPath();
        g.arc(view.cx, view.cy, view.r, 0, Math.PI * 2);
        g.fillStyle = rim;
        g.fill();

        // Fine magnitude- and opacity-modulated great-circle flow filaments (dense network legibility).
        const emax = Math.max(1e-12, ...model.edges.map(e => Math.abs(e.value ?? 0)));
        g.lineCap = 'round';
        g.lineJoin = 'round';
        for (const e of model.edges) {
            const amount = Number.isFinite(e.value);
            const norm = amount ? Math.min(1, Math.abs(e.value) / emax) : 0;
            const mag = amount ? Math.pow(norm, 0.7) : 0;
            const width = amount ? 0.45 + 1.65 * mag : 0.65;
            const runs = visibleRuns(greatCircle(e.from, e.to, 56), view);
            if (!runs.length)
                continue;
            const strokeRuns = () => {
                for (const run of runs) {
                    g.beginPath();
                    run.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
                    g.stroke();
                }
            };
            if (!amount || e.value === 0) {
                g.strokeStyle = 'rgba(155, 205, 245, 0.45)';
                g.globalAlpha = !amount ? 0.32 : 0.16;
                g.lineWidth = width;
                g.setLineDash(amount ? [] : [3, 4]);
                strokeRuns();
            }
            else {
                g.setLineDash([]);
                const alpha = 0.16 + 0.78 * mag;
                const coreColor = norm > 0.72 ? '#fb7185' : norm > 0.34 ? '#fbbf24' : '#7dd3fc';
                const glowColor = norm > 0.72 ? 'rgba(251, 113, 133, 0.22)' : norm > 0.34 ? 'rgba(251, 191, 36, 0.20)' : 'rgba(125, 211, 252, 0.18)';
                // Pass 1: delicate magnitude-scaled atmospheric halo (thin, never chunky)
                g.strokeStyle = glowColor;
                g.globalAlpha = alpha * 0.7;
                g.lineWidth = width + 1.8 * mag;
                strokeRuns();
                // Pass 2: crisp thin data filament
                g.strokeStyle = coreColor;
                g.globalAlpha = alpha;
                g.lineWidth = width;
                strokeRuns();
                // Pass 3: hair-fine incandescent spine on top-magnitude corridors
                if (norm > 0.45) {
                    g.strokeStyle = '#fff7ed';
                    g.globalAlpha = 0.55 * mag;
                    g.lineWidth = Math.max(0.35, width * 0.32);
                    strokeRuns();
                }
            }
        }
        g.globalAlpha = 1;
        g.setLineDash([]);
        g.restore();

        // Crisp atmospheric horizon edge stroke.
        g.beginPath();
        g.arc(view.cx, view.cy, view.r, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(148, 198, 250, 0.48)';
        g.lineWidth = 1.25;
        g.stroke();

        // ── Zero-overlap callout label layout with outward radial fanning & leader lines ──────────────────────
        const fontName = '600 12px system-ui, -apple-system, sans-serif';
        const fontVal = '700 11.5px ui-monospace, SFMono-Regular, system-ui, sans-serif';
        const frontNodes = [];
        for (const n of placed) {
            const p = project(n.lat, n.lon, view);
            if (p.front)
                frontNodes.push({ n, p });
        }
        // Priority: selected node first, then highest value, then chokepoint / named places.
        const order = [...frontNodes].sort((a, b) =>
            (b.n.id === model.selected) - (a.n.id === model.selected)
            || (Number.isFinite(b.n.value) ? 1 : 0) - (Number.isFinite(a.n.value) ? 1 : 0)
            || (Math.abs(b.n.value) || 0) - (Math.abs(a.n.value) || 0)
            || a.n.id.localeCompare(b.n.id));

        const dots = frontNodes.map(({ p }) => [p.x - 9, p.y - 9, p.x + 9, p.y + 9]);
        const boxes = [];
        const leaders = [];
        const places = new Map();
        const padX = 7, ph = 21, gap = 5;

        const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
        const fits = cand =>
            cand[0] >= 6 && cand[1] >= 6 && cand[2] <= w - 6 && cand[3] <= h - 6
            && !boxes.some(b => overlaps(cand, b))
            && !dots.some(d => overlaps(cand, d));

        for (const { n, p } of order) {
            g.font = fontName;
            const nameText = String(n.label ?? n.id);
            const nameW = g.measureText(nameText).width;
            const hasVal = Number.isFinite(n.value);
            const valText = hasVal ? fmt(n.value) : '';
            g.font = fontVal;
            const valW = hasVal ? g.measureText(valText).width + 6 : 0;
            const pw = Math.ceil(nameW + valW + padX * 2);

            // Compute outward unit vector away from nearby crowded neighbours so dense regions (Persian Gulf, Europe)
            // fan cleanly outward in a starburst with short non-crossing leaders and zero collisions.
            let nx = 0, ny = 0, near = 0;
            for (const other of frontNodes) {
                if (other.n.id === n.id)
                    continue;
                const dx = p.x - other.p.x, dy = p.y - other.p.y, d = Math.hypot(dx, dy);
                if (d < 140 && d > 0.5) {
                    const wt = (140 - d) / 140;
                    nx += (dx / d) * wt;
                    ny += (dy / d) * wt;
                    near++;
                }
            }
            const outAngle = near > 0 && Math.hypot(nx, ny) > 0.05 ? Math.atan2(ny, nx) : 0;

            let chosen = null;
            const closeSlots = [
                { x: p.x + 12, y: p.y - ph / 2, ang: 0 },
                { x: p.x - 12 - pw, y: p.y - ph / 2, ang: Math.PI },
                { x: p.x - pw / 2, y: p.y - ph - 12, ang: -Math.PI / 2 },
                { x: p.x - pw / 2, y: p.y + 12, ang: Math.PI / 2 },
                { x: p.x + 11, y: p.y - ph - 9, ang: -Math.PI / 4 },
                { x: p.x - 11 - pw, y: p.y - ph - 9, ang: -3 * Math.PI / 4 },
                { x: p.x + 11, y: p.y + 9, ang: Math.PI / 4 },
                { x: p.x - 11 - pw, y: p.y + 9, ang: 3 * Math.PI / 4 },
            ];
            if (near > 0) {
                const angDiff = a => Math.abs(Math.atan2(Math.sin(a - outAngle), Math.cos(a - outAngle)));
                closeSlots.sort((a, b) => angDiff(a.ang) - angDiff(b.ang));
            }
            // In dense clusters (3+ neighbours), go straight to clean leader callouts so pills don't cover adjacent Gulf states.
            if (near < 3) {
                for (const s of closeSlots) {
                    const bx = [s.x - gap, s.y - gap, s.x + pw + gap, s.y + ph + gap];
                    if (fits(bx)) {
                        chosen = { x: s.x, y: s.y, pw, ph, nameText, valText, nameW, leader: false };
                        boxes.push(bx);
                        break;
                    }
                }
            }

            if (!chosen) {
                let best = null, bestScore = Infinity;
                const radii = [38, 62, 88, 116, 146, 178, 212];
                for (const rad of radii) {
                    for (let k = 0; k < 24; k++) {
                        const ang = outAngle + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
                        const ax = p.x + Math.cos(ang) * rad, ay = p.y + Math.sin(ang) * rad;
                        const x = Math.cos(ang) >= 0 ? ax : ax - pw;
                        const y = ay - ph / 2;
                        const bx = [x - gap, y - gap, x + pw + gap, y + ph + gap];
                        if (!fits(bx))
                            continue;
                        const pillBox = [x, y, x + pw, y + ph];
                        const anc = anchorOnBox(pillBox, p.x, p.y);
                        const crossings = leaders.filter(([a, b]) => segCross([p.x, p.y], anc, a, b)).length;
                        const align = Math.abs(Math.atan2(Math.sin(ang - outAngle), Math.cos(ang - outAngle)));
                        const score = rad + crossings * 160 + align * 20;
                        if (score < bestScore) {
                            bestScore = score;
                            best = { x, y, pw, ph, nameText, valText, nameW, leader: true, anc, bx };
                        }
                    }
                    if (best && bestScore < rad + 45)
                        break;
                }
                if (best) {
                    boxes.push(best.bx);
                    leaders.push([[p.x, p.y], best.anc]);
                    chosen = best;
                }
            }
            if (chosen)
                places.set(n.id, chosen);
        }

        // 1. Draw crisp thin leader lines underneath dots and pills (subtle dark halo + bright hairline).
        for (const { n, p } of frontNodes) {
            const at = places.get(n.id);
            if (!at?.leader)
                continue;
            g.beginPath();
            g.moveTo(p.x, p.y);
            g.lineTo(at.anc[0], at.anc[1]);
            g.strokeStyle = 'rgba(10, 14, 20, 0.55)';
            g.lineWidth = 2.4;
            g.stroke();

            g.beginPath();
            g.moveTo(p.x, p.y);
            g.lineTo(at.anc[0], at.anc[1]);
            g.strokeStyle = n.id === 'hormuz' ? '#ffcf56' : 'rgba(235, 242, 252, 0.85)';
            g.lineWidth = 1.05;
            g.stroke();

            g.beginPath();
            g.arc(at.anc[0], at.anc[1], 2, 0, Math.PI * 2);
            g.fillStyle = n.id === 'hormuz' ? '#ffcf56' : '#e8eff8';
            g.fill();
        }

        // 2. Draw entity marker dots (special glowing amber beacon ring for Strait of Hormuz chokepoint).
        for (const { n, p } of frontNodes) {
            const selected = n.id === model.selected;
            const isChoke = n.id === 'hormuz';
            const radius = selected ? 7.5 : isChoke ? 5.8 : Number.isFinite(n.value) ? 5.2 : 4.2;

            if (isChoke) {
                g.beginPath();
                g.arc(p.x, p.y, radius + 6.5, 0, Math.PI * 2);
                g.strokeStyle = 'rgba(255, 204, 72, 0.58)';
                g.lineWidth = 1.6;
                g.stroke();
            }
            g.beginPath();
            g.arc(p.x, p.y, radius + 2.2, 0, Math.PI * 2);
            g.fillStyle = 'rgba(8, 12, 18, 0.72)';
            g.fill();

            g.beginPath();
            g.arc(p.x, p.y, radius, 0, Math.PI * 2);
            g.fillStyle = isChoke ? '#ffbf2e' : Number.isFinite(n.value) ? rgb(ramp(0.15 + 0.8 * scale01(n.value, lo, hi))) : '#8b97a8';
            g.fill();
            g.lineWidth = selected ? 2.4 : 1.3;
            g.strokeStyle = selected ? brand : '#ffffff';
            if (n.boundary)
                g.setLineDash([2, 2]);
            g.stroke();
            g.setLineDash([]);
        }

        // 3. Draw high-contrast frosted pill callout badges (razor-sharp over satellite terrain & glowing arcs).
        const pillFill = dark ? 'rgba(13, 17, 24, 0.9)' : 'rgba(16, 22, 32, 0.88)';
        const pillStroke = 'rgba(205, 224, 248, 0.28)';
        const pillText = '#f4f7fb';
        const valColor = '#ffcf54';
        for (const { n } of frontNodes) {
            const at = places.get(n.id);
            if (!at)
                continue;
            const selected = n.id === model.selected;
            const isChoke = n.id === 'hormuz';
            g.save();
            g.shadowColor = 'rgba(0, 0, 0, 0.42)';
            g.shadowBlur = 7;
            g.shadowOffsetY = 2;
            roundRect(g, at.x, at.y, at.pw, at.ph, 5);
            g.fillStyle = isChoke ? 'rgba(38, 28, 12, 0.92)' : pillFill;
            g.fill();
            g.restore();

            roundRect(g, at.x, at.y, at.pw, at.ph, 5);
            g.strokeStyle = selected || isChoke ? '#ffca42' : pillStroke;
            g.lineWidth = selected || isChoke ? 1.3 : 0.9;
            g.stroke();

            const ty = at.y + at.ph - 6.5;
            g.font = fontName;
            g.fillStyle = isChoke ? '#ffe394' : pillText;
            g.fillText(at.nameText, at.x + padX, ty);
            if (at.valText) {
                g.font = fontVal;
                g.fillStyle = valColor;
                g.fillText(at.valText, at.x + padX + at.nameW + 6, ty);
            }
        }

        // Discreet NASA Earth Observatory attribution when Blue Marble imagery is displayed.
        if (tex) {
            g.font = '10px system-ui, sans-serif';
            g.fillStyle = dim;
            g.globalAlpha = 0.65;
            // i18n-ignore: proper attribution string requested by NASA Earth Observatory
            const credit = 'Earth: NASA Earth Observatory';
            g.fillText(credit, w - g.measureText(credit).width - 10, h - 8);
            g.globalAlpha = 1;
        }

        Object.assign(facts, { countries: filled, labels: places.size, front: frontNodes.length, choropleth: [...tone.keys()], at: { lat: view.lat, lon: view.lon } });
        return { lo, hi };
    }
    const at = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, moved: 0, pan: !!e.shiftKey }; canvas.setPointerCapture?.(e.pointerId); });
    canvas.addEventListener('pointermove', e => {
        if (!drag)
            return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.moved += Math.abs(dx) + Math.abs(dy);
        drag.x = e.clientX;
        drag.y = e.clientY;
        if (drag.pan) {
            // The disc stays on the canvas: it can be moved by its own radius, no further.
            const keep = view.r;
            pan = { x: Math.max(-keep, Math.min(keep, pan.x + dx)), y: Math.max(-keep, Math.min(keep, pan.y + dy)) };
        }
        else
            view = dragView(view, dx, dy);
        draw();
    });
    canvas.addEventListener('pointerup', e => {
        const d = drag;
        drag = null;
        if (d && d.moved < 4) {
            const [x, y] = at(e);
            onPick(hitGlobe(model.nodes.filter(n => Number.isFinite(n.lat)), view, x, y) ?? null);
        }
        else
            onView({ lat: view.lat, lon: view.lon, zoom, pan });
    });
    // A read-only debug/automation hook: where a place is on screen now, and what was drawn (the browser check uses it).
    Object.defineProperty(canvas, '__globe', { value: { screenOf: (lat, lon) => { const p = project(lat, lon, view), r = canvas.getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y, front: p.front }; }, drawn: () => ({ nodes: model.nodes.length, edges: model.edges.length, selected: model.selected ?? null, countries: facts.countries, labels: facts.labels, front: facts.front ?? 0, choropleth: facts.choropleth, at: facts.at ?? null, pan: { ...pan }, centre: { x: view.cx, y: view.cy } }) }, enumerable: false });
    attachTrackpadGestures(canvas, {
        onZoom(factor) {
            zoom = Math.max(0.6, Math.min(6, zoom * factor));
            draw();
            onView({ lat: view.lat, lon: view.lon, zoom, pan });
        },
        onPan(dx, dy, e) {
            if (e.shiftKey) {
                const keep = Math.max(60, view.r * 0.75);
                pan = { x: Math.max(-keep, Math.min(keep, pan.x + dx)), y: Math.max(-keep, Math.min(keep, pan.y + dy)) };
            } else {
                view = dragView(view, dx, dy);
            }
            draw();
            onView({ lat: view.lat, lon: view.lon, zoom, pan });
        },
    });
    return { draw, view: () => ({ lat: view.lat, lon: view.lon, zoom, pan: { ...pan } }), setView(v) { view = { ...view, ...v }; zoom = v.zoom ?? zoom; if (v.pan) pan = { x: Number(v.pan.x) || 0, y: Number(v.pan.y) || 0 }; centred = true; draw(); } };
}

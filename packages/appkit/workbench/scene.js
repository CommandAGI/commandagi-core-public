import { FINGER_PX, pressRing, resolvePress } from '../../domain/world/sim-touch.js';
import { bounds } from '../../domain/world/geometry.js';
import { setting } from './prefs.js';
import { l10n } from './i18n.js';
import { cutAt } from '../../domain/world/view.js';
import { attachTrackpadGestures } from './trackpad.js';
// Self-contained triangle renderer, no network or package dependency. Coordinates are millimetres, Z up.
// "realistic": linear-space GGX/Cook-Torrance, a procedural roughness-prefiltered indoor environment, a PCF key-light
// shadow map, an overhead "sky cover" map for AO under shelves, screen-space AO (WebGL2), triplanar bump textures in
// real millimetres, ACES filmic tone mapping and MSAA. "fast": plain shading without those passes.
// Without WebGL, a CPU painter's-algorithm fallback draws the same meshes.
const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const n = Math.hypot(...a) || 1; return a.map(v => v / n); };
function mul(a, b) { const c = Array(16).fill(0); for (let col = 0; col < 4; col++)
    for (let row = 0; row < 4; row++)
        for (let k = 0; k < 4; k++)
            c[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k]; return c; }
function look(eye, target, up = [0, 0, 1]) { const z = unit(sub(eye, target)), x = unit(cross(up, z)), y = cross(z, x); return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]; }
/** How far (CSS px) round a mouse's press a body is still taken: a pixel-exact ray missed a rod a few pixels wide. */
const PICK_PX = 6;
function project(fov, aspect, near, far) { const f = 1 / Math.tan(fov / 2); return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]; }
function ortho(l, r, b, t, n, f) { return [2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, -2 / (f - n), 0, -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1]; }
const apply = (m, p) => [0, 1, 2].map(r => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
/** Selection tints toward the accent and does not replace the colour, so CAD detail stays readable. */
const ACCENT = [.48, 1, .70];
/**
 * A vertex as the GPU takes it: position, normal, linear colour (three numbers each) and the coordinates its material's
 * images are read at (two). A mesh with no images has 0, 0 there.
 */
const FLOATS = 11, STRIDE = FLOATS * 4;
/** The texture units of a material's own images (the realistic path's procedural and light maps take 0 to 4). */
const SURFACE_UNITS = Object.freeze({ color: 5, normal: 6, roughness: 7, metalness: 8, ao: 9 });
const surfaceIds = new WeakMap();
let surfaceSeq = 0;
/** A material's images as one key of the draw groups: the same surface object is one group, one set of bindings. */
const surfaceKey = surface => { if (!surface)
    return ''; let id = surfaceIds.get(surface); if (!id)
    surfaceIds.set(surface, id = ++surfaceSeq); return `s${id}`; };
/** sRGB byte to the linear value the shaders take, as a mesh's one colour is (x ** 2.2). */
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => Math.pow(i / 255, 2.2));
const shade = (item, selected) => { const c = item.color ?? [.65, .72, .7]; return item.id && item.id === selected ? c.map((x, i) => x * .55 + ACCENT[i] * .45) : c; };
/** The person's render preferences (client/prefs.js, view layer (a)). A view passes its resolved values instead. */
export function scenePrefs() { return { quality: setting('world.quality'), room: setting('world.walls') }; }
// ---------------------------------------------------------------------------------------------------------------
// Materials. Names follow scripts/workbench/cad/convert.py MATERIALS plus room surfaces. tile = texture repeat in mm,
// bump = normal perturbation, mottle/speck = albedo variation, rvar = roughness variation, tex = bump pattern.
/** A lit part's emissive term, colour × strength (pose.js: a link's `emit`); none for everything else. No bloom. */
const NO_GLOW = [0, 0, 0];
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/**
 * A posed mesh (a robot link) has `local` triangles (metres, its own frame; the same object every frame) and `model`, the
 * rigid column-major 4x4 that stands them in the scene in millimetres. Posing it again is a new `model`; its triangles are
 * uploaded once per local object.
 */
const isPosed = m => !!(m.local && m.model);
/** A local triangle set's box in millimetres (its positions are metres). */
function localBox(local) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], p = local.positions;
    for (let i = 0; i < p.length; i++) {
        const v = p[i] * 1000, a = i % 3;
        if (v < lo[a])
            lo[a] = v;
        if (v > hi[a])
            hi[a] = v;
    }
    return { min: lo, max: hi };
}
/** The corners-bounds (mm) of a posed mesh's local box under its model: a box that holds the mesh, tight to within the rotation. */
function posedBounds(box, M) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) {
        const x = c & 1 ? box.max[0] : box.min[0], y = c & 2 ? box.max[1] : box.min[1], z = c & 4 ? box.max[2] : box.min[2];
        for (let a = 0; a < 3; a++) {
            const v = M[a] * x + M[4 + a] * y + M[8 + a] * z + M[12 + a];
            if (v < min[a])
                min[a] = v;
            if (v > max[a])
                max[a] = v;
        }
    }
    return { min, max };
}
const M = (tex, tile, bump, metal, rough, extra = {}) => ({ tex, tile, bump, metal, rough, mottle: .04, speck: 0, rvar: .15, emit: 0, ...extra });
export const RENDER_MATERIALS = {
    aluminium: M('brush', 140, .55, 1, .35, { rvar: .45, mottle: .02 }),
    'anodized-dark': M('brush', 90, .18, .9, .42, { rvar: .25 }),
    steel: M('brush', 160, .45, 1, .28, { rvar: .4, mottle: .02 }),
    'painted-metal': M('peel', 55, .2, 0, .5, { rvar: .15 }),
    'powder-coat': M('peel', 38, .6, 0, .6, { rvar: .12, mottle: .05 }),
    'plastic-dark': M('stipple', 22, .3, 0, .55, { rvar: .2, mottle: .05 }),
    'plastic-light': M('stipple', 22, .4, 0, .45, { rvar: .15 }),
    rubber: M('stipple', 9, .7, 0, .9, { mottle: .06, rvar: .05 }),
    glass: M('none', 100, 0, 0, .05, { mottle: 0, rvar: 0 }),
    // A painted or moulded finish with no relief: satin (a matte-to-satin paint over a filled part) and gloss (lacquer).
    satin: M('none', 100, 0, 0, .42, { mottle: 0, rvar: 0 }),
    gloss: M('none', 100, 0, 0, .12, { mottle: 0, rvar: 0 }),
    pcb: M('stipple', 6, .12, 0, .35, { mottle: .14, rvar: .2 }),
    'pei-bed': M('fine', 18, .8, 0, .6, { mottle: .1, speck: .35, rvar: .25 }),
    laminate: M('fine', 220, .08, 0, .45, { mottle: .07, speck: .05, rvar: .2 }),
    wood: M('grain', 260, .15, 0, .6, { mottle: .22, rvar: .2 }),
    'floor-epoxy': M('fine', 700, .08, 0, .24, { mottle: .26, speck: .18, rvar: .4, varyTile: 2600 }),
    'wall-paint': M('peel', 600, .025, 0, .85, { mottle: .02, rvar: .04 }),
    'ceiling-tile': M('stipple', 160, .9, 0, .95, { mottle: .02, rvar: 0 }),
    'light-panel': M('none', 100, 0, 0, .3, { emit: 7, mottle: 0, rvar: 0 }),
    studio: M('none', 100, 0, 0, .85, { mottle: 0, rvar: 0 }),
    // A person's (sim-mesh.js skinnedLook): skin with a fine pore relief, cloth with a weave, hair with a strand grain.
    skin: M('fine', 24, .1, 0, .5, { mottle: .05, rvar: .12 }),
    fabric: M('stipple', 4, .35, 0, .9, { mottle: .05, rvar: .08 }),
    hair: M('grain', 8, .18, 0, .8, { mottle: .06, rvar: .1 }),
    default: M('stipple', 40, .2, 0, .55),
};
/** Pure: resolved render parameters. GLB metallic/roughness factors override the vocabulary defaults. */
export function renderMaterial(mesh) {
    const src = mesh.material ?? {}, name = RENDER_MATERIALS[src.name] ? src.name : 'default', base = RENDER_MATERIALS[name];
    // `surface`: the material's own images (a body's photographed maps, a placed file's textures: world/surface-maps.js),
    // each an image or a ref the view's reader decodes (setImageReader), with `alphaCut` (a leaf's cut-out) and `opacity`.
    const surface = src.surface && typeof src.surface === 'object' ? src.surface : null, opacity = Number.isFinite(src.opacity) ? Math.max(0, Math.min(1, src.opacity)) : 1;
    return { ...base, name, proxy: src.proxy === true, metal: Number.isFinite(src.metallic) ? src.metallic : base.metal, rough: Number.isFinite(src.roughness) ? src.roughness : base.rough, surface, opacity };
}
// ---------------------------------------------------------------------------------------------------------------
// Room: floor, walls, baseboards, ceiling grid and light panels. Each part carries its culling plane: walls between
// the camera and the units disappear, so an orbit from outside shows a cut-away room.
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
function slab(min, max) { const [x0, y0, z0] = min, [x1, y1, z1] = max, v = (x, y, z) => [x, y, z];
    return [...quad(v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1)), ...quad(v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0), v(x1, y0, z0)), ...quad(v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1)), ...quad(v(x1, y1, z0), v(x0, y1, z0), v(x0, y1, z1), v(x1, y1, z1)), ...quad(v(x0, y1, z0), v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1)), ...quad(v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1), v(x1, y0, z1))]; }
function flatNormals(p) { const n = []; for (let i = 0; i < p.length; i += 9) {
    const u = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]], w = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]], c = unit(cross(u, w));
    n.push(...c, ...c, ...c);
} return n; }
/** A world's space as a room. `floor` only (a world with no declared space) draws just the ground under the units. */
export function roomMeshes({ min, max, height = 3000, floor = false }) {
    const [x0, y0] = min, [x1, y1] = max, H = height, out = [];
    // Flag surfaces (floor, wall, ceiling planes) so the painter's-algorithm fallback draws them before details.
    const part = (room, plane, positions, color, name) => out.push({ room, plane, positions, normals: flatNormals(positions), color, material: { name }, surface: positions.length === 18 && ['floor-epoxy', 'wall-paint', 'ceiling-tile'].includes(name) });
    part('floor', { p: [0, 0, 0], n: [0, 0, 1] }, quad([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]), [.40, .42, .43], 'floor-epoxy');
    if (floor)
        return out;
    const walls = [['wall-s', [0, y0, 0], [0, 1, 0], [x0, y0], [x1, y0]], ['wall-n', [0, y1, 0], [0, -1, 0], [x1, y1], [x0, y1]], ['wall-w', [x0, 0, 0], [1, 0, 0], [x0, y1], [x0, y0]], ['wall-e', [x1, 0, 0], [-1, 0, 0], [x1, y0], [x1, y1]]];
    for (const [room, p, n, a, b] of walls) {
        const plane = { p, n };
        part(room, plane, quad([...a, 0], [...b, 0], [...b, H], [...a, H]), [.72, .72, .69], 'wall-paint');
        // Rubber cove base, 100 mm tall and 12 mm proud of the wall.
        const lo = [Math.min(a[0], b[0]) + (n[0] < 0 ? -12 : 0), Math.min(a[1], b[1]) + (n[1] < 0 ? -12 : 0), 0], hi = [Math.max(a[0], b[0]) + (n[0] > 0 ? 12 : 0), Math.max(a[1], b[1]) + (n[1] > 0 ? 12 : 0), 100];
        part(room, plane, slab(lo, hi), [.30, .31, .32], 'rubber');
    }
    // Door on the north wall: frame and leaf, slightly proud so they never z-fight the paint.
    const dx = x0 + (x1 - x0) * .78;
    const north = walls[1].slice(1, 3), plane = { p: north[0], n: north[1] };
    part('wall-n', plane, slab([dx - 520, y1 - 25, 0], [dx + 520, y1 - 1, 2180]), [.55, .57, .58], 'painted-metal');
    part('wall-n', plane, slab([dx - 455, y1 - 35, 10], [dx + 455, y1 - 25, 2115]), [.36, .42, .46], 'painted-metal');
    part('wall-n', plane, slab([dx + 330, y1 - 100, 1000], [dx + 400, y1 - 35, 1030]), [.75, .76, .76], 'steel');
    const ceiling = { p: [0, 0, H], n: [0, 0, -1] };
    part('ceiling', ceiling, quad([x0, y1, H], [x1, y1, H], [x1, y0, H], [x0, y0, H]), [.86, .86, .84], 'ceiling-tile');
    // Recessed 1200 x 600 LED troffers in a grid, aligned with the environment map's panels.
    const panels = [], trims = [];
    for (let x = x0 + 1200; x + 600 <= x1 - 400; x += 2400)
        for (let y = y0 + 900; y + 300 <= y1 - 300; y += 1800) {
            panels.push(...quad([x - 600, y + 300, H - 6], [x + 600, y + 300, H - 6], [x + 600, y - 300, H - 6], [x - 600, y - 300, H - 6]));
            trims.push(...slab([x - 630, y - 330, H - 12], [x + 630, y - 300, H]), ...slab([x - 630, y + 300, H - 12], [x + 630, y + 330, H]), ...slab([x - 630, y - 300, H - 12], [x - 600, y + 300, H]), ...slab([x + 600, y - 300, H - 12], [x + 630, y + 300, H]));
        }
    if (panels.length) {
        part('ceiling', ceiling, panels, [1, 1, 1], 'light-panel');
        part('ceiling', ceiling, trims, [.85, .86, .86], 'aluminium');
    }
    return out;
}
/**
 * The studio backdrop (a world view's `backdrop: 'studio'`): a light disc of floor under the units' footprint
 * ({ c: [x, y], r }) that fades into a plain background of the same tone, so a product stands on a seamless sweep. The
 * disc ends where the fade is complete: past it is background, which screen-space AO leaves alone. No walls.
 */
export const STUDIO_BACKGROUND = [.84, .85, .86];
/** What the room view shows past its floor and walls, per shell theme (`<html data-theme>`) and quality. */
// How long a software rasterizer's view stays on fast frames after input, and after any other change (SceneView.unsettled).
const INPUT_SETTLE_MS = 220, SETTLE_MS = 1000;
const ROOM_BACKGROUND = { dark: { realistic: [.055, .075, .085], fast: [.045, .060, .067], cpu: '#0b0f11' }, light: { realistic: [.80, .83, .85], fast: [.82, .85, .86], cpu: '#d2d8db' } };
const roomBackground = () => ROOM_BACKGROUND[globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
export const studioFade = ({ c, r }) => [c[0], c[1], r * 1.3, r * 4.5];
/** The grid floor reaches further before it fades: a floor to stand a scene on, out toward the horizon. */
export const gridFade = ({ c, r }) => [c[0], c[1], r * 2.5, r * 14];
/**
 * The grid backdrop's colours (display values), per shell theme (`<html data-theme>`, read at each frame, so a theme
 * switch redraws it): in the dark, a near-black blue ground with faint cell lines and brighter section lines (the arm
 * lab of the CommandAGI landing page: #0d1116, #2a3644, #3d5878); in the light, the public pages' warm paper (#f7f5f0)
 * ruled in grey-blue lines, so an embed sits in its light page as a white sky (owner, 2026-11-04).
 */
export const GRID_THEMES = {
    dark: { back: [.051, .067, .086], cell: [.165, .212, .267], section: [.239, .345, .471] },
    light: { back: [.969, .961, .941], cell: [.890, .890, .895], section: [.760, .795, .845] },
};
const gridTheme = () => GRID_THEMES[globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
/** The ghost's colour by default: a light blue, a fifth opaque (the landing page's predicted pose). */
export const GHOST = [.42, .66, 1, .24];
/** Pure: the grid's cell and section spacing (mm) for a footprint: a section is a round length near a third of its radius, a cell a fifth of that. */
export function gridSpacing({ r }) {
    const want = r / 3, steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000], section = steps.find(x => x >= want) ?? steps.at(-1);
    return [section / 5, section];
}
export function studioMeshes(footprint = { c: [0, 0], r: 1000 }, floor = [.62, .63, .64], R = studioFade(footprint)[3]) {
    const [cx, cy] = footprint.c, n = 64, positions = [];
    for (let i = 0; i < n; i++) {
        const a = i / n * 2 * Math.PI, b = (i + 1) / n * 2 * Math.PI;
        positions.push(cx, cy, 0, cx + R * Math.cos(a), cy + R * Math.sin(a), 0, cx + R * Math.cos(b), cy + R * Math.sin(b), 0);
    }
    return [{ room: 'floor', plane: { p: [0, 0, 0], n: [0, 0, 1] }, positions, normals: flatNormals(positions), color: floor, material: { name: 'studio' }, surface: true }];
}
/** Pure: where meshes stand on the floor: the centre and half-diagonal (mm) of their x, y bounds. */
export function footprint(items) {
    if (!items.length)
        return { c: [0, 0], r: 1000 };
    const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const m of items)
        for (let a = 0; a < 2; a++) {
            lo[a] = Math.min(lo[a], m.bounds.min[a]);
            hi[a] = Math.max(hi[a], m.bounds.max[a]);
        }
    return { c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], r: Math.max(150, Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 2) };
}
/** Pure: draw a room part only while the camera is on its interior side. */
export const roomPartVisible = (m, eye) => dot(sub(eye, m.plane.p), m.plane.n) > 0;
// ---------------------------------------------------------------------------------------------------------------
// Procedural textures (generated once per page, tileable, 256 px). RG = bump slope, B = extra scalar.
function rng(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const TEX = 256;
function noise(cx, cy, seed) { const r = rng(seed), g = Float32Array.from({ length: cx * cy }, r), out = new Float32Array(TEX * TEX);
    for (let y = 0; y < TEX; y++)
        for (let x = 0; x < TEX; x++) {
            const u = x * cx / TEX, v = y * cy / TEX, i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, su = fu * fu * (3 - 2 * fu), sv = fv * fv * (3 - 2 * fv);
            const at = (a, b) => g[(b % cy) * cx + (a % cx)];
            out[y * TEX + x] = (at(i, j) * (1 - su) + at(i + 1, j) * su) * (1 - sv) + (at(i, j + 1) * (1 - su) + at(i + 1, j + 1) * su) * sv;
        } return out; }
const mix = (...layers) => { const out = new Float32Array(TEX * TEX); for (const [w, l] of layers)
    for (let i = 0; i < out.length; i++)
        out[i] += w * l[i]; return out; };
function encodeBump(h, extra) { const g = new Float32Array(TEX * TEX * 2); let rms = 0;
    for (let y = 0; y < TEX; y++)
        for (let x = 0; x < TEX; x++) {
            const at = (a, b) => h[((b + TEX) % TEX) * TEX + (a + TEX) % TEX], i = (y * TEX + x) * 2;
            g[i] = at(x + 1, y) - at(x - 1, y);
            g[i + 1] = at(x, y + 1) - at(x, y - 1);
            rms += g[i] * g[i] + g[i + 1] * g[i + 1];
        }
    const k = .3 / Math.sqrt(rms / (TEX * TEX * 2) || 1), out = new Uint8Array(TEX * TEX * 4);
    for (let i = 0; i < TEX * TEX; i++) {
        out[i * 4] = Math.round(255 * Math.max(0, Math.min(1, .5 + g[i * 2] * k)));
        out[i * 4 + 1] = Math.round(255 * Math.max(0, Math.min(1, .5 + g[i * 2 + 1] * k)));
        out[i * 4 + 2] = Math.round(255 * Math.max(0, Math.min(1, extra ? extra[i] : h[i])));
        out[i * 4 + 3] = 255;
    } return out; }
let textureData = null;
function proceduralTextures() {
    if (textureData)
        return textureData;
    const white = noise(256, 256, 11), streak = mix([.55, noise(2, 256, 3)], [.3, noise(4, 128, 4)], [.15, noise(1, 64, 5)]);
    // A few long hairline scratches on the brushed finish.
    const r = rng(9);
    for (let s = 0; s < 22; s++) {
        const y0 = r() * TEX, slope = (r() - .5) * .04, len = TEX * (.3 + r() * .7), x0 = r() * TEX, depth = .25 + r() * .35;
        for (let t = 0; t < len; t++) {
            const x = Math.floor(x0 + t) % TEX, y = (Math.floor(y0 + slope * t) % TEX + TEX) % TEX;
            streak[y * TEX + x] -= depth;
        }
    }
    const stipple = mix([.5, noise(48, 48, 21)], [.35, noise(96, 96, 22)], [.15, white]).map(v => Math.pow(v, 1.6));
    const peel = mix([.55, noise(14, 14, 31)], [.35, noise(28, 28, 32)], [.1, noise(56, 56, 33)]);
    const fine = mix([.35, noise(64, 64, 41)], [.65, white]);
    const grain = mix([.6, noise(3, 90, 51)], [.3, noise(6, 180, 52)], [.1, white]);
    const mottle = mix([.4, noise(3, 3, 61)], [.3, noise(6, 6, 62)], [.18, noise(12, 12, 63)], [.12, noise(24, 24, 64)]);
    const mid = mix([.5, noise(16, 16, 71)], [.5, noise(32, 32, 72)]);
    const speck = white.map((v, i) => Math.max(0, Math.min(1, (v - .72) * 4 + (mid[i] - .5) * .6)));
    const vary = new Uint8Array(TEX * TEX * 4);
    for (let i = 0; i < TEX * TEX; i++) {
        vary[i * 4] = Math.round(255 * Math.max(0, Math.min(1, (mottle[i] - .5) * 1.8 + .5)));
        vary[i * 4 + 1] = Math.round(255 * Math.max(0, Math.min(1, (mid[i] - .5) * 1.8 + .5)));
        vary[i * 4 + 2] = Math.round(255 * speck[i]);
        vary[i * 4 + 3] = 255;
    }
    const flat = new Uint8Array(TEX * TEX * 4).fill(128);
    for (let i = 3; i < flat.length; i += 4)
        flat[i] = 255;
    return textureData = { brush: encodeBump(streak), stipple: encodeBump(stipple), peel: encodeBump(peel), fine: encodeBump(fine), grain: encodeBump(grain), none: flat, vary };
}
// ---------------------------------------------------------------------------------------------------------------
// Procedural HDR indoor environment (radiance, linear), GGX-prefiltered on the CPU into an equirect atlas:
// rows 0..5 = roughness 0, .2 … 1, row 6 = cosine-weighted irradiance. RGBM-encoded (range 8) in RGBA8.
const ENV_W = 128, ENV_H = 64, ENV_LEVELS = 8, RGBM = 8;
function envRadiance(x, y, z) {
    const h = Math.hypot(x, y) || 1e-6;
    if (z > .02) {
        const t = 2000 / z, px = x * t, py = y * t;
        if (Math.hypot(px, py) < 5200) {
            const gx = ((px + 600) % 2400 + 2400) % 2400, gy = ((py + 300) % 1800 + 1800) % 1800;
            if (gx < 1200 && gy < 600)
                return [7.4, 7.15, 6.8];
            const frame = (gx < 1240 && gy < 640) ? .55 : 1;
            const beam = (Math.abs(px % 2400) < 90 || Math.abs(py % 1800) < 70) ? .68 : 1;
            return [.46 * frame * beam, .47 * frame * beam, .48 * frame * beam];
        }
    }
    if (z > -.02 || (h > 0 && -1000 / z * h > 5200)) {
        // Industrial hall walls: clerestory skylight band on one wall, darker structural dado & bay door for crisp metallic contrast.
        const az = Math.atan2(y, x), up = Math.max(0, Math.min(1, z * 2 + .5));
        if (az > -2.35 && az < -0.85 && z > .28 && z < .56)
            return [3.6, 4.1, 4.8];
        const door = (az > 1.05 && az < 1.38 && z < .26) ? .36 : 1;
        const dado = z < .08 ? .78 : 1;
        return [(.24 + .16 * up) * door * dado, (.245 + .16 * up) * door * dado, (.24 + .155 * up) * door * dado];
    }
    return [.10, .105, .115];
}
function hammersley(i, n) { let b = i; b = (b << 16 | b >>> 16) >>> 0; b = ((b & 0x55555555) << 1 | (b & 0xAAAAAAAA) >>> 1) >>> 0; b = ((b & 0x33333333) << 2 | (b & 0xCCCCCCCC) >>> 2) >>> 0; b = ((b & 0x0F0F0F0F) << 4 | (b & 0xF0F0F0F0) >>> 4) >>> 0; b = ((b & 0x00FF00FF) << 8 | (b & 0xFF00FF00) >>> 8) >>> 0; return [i / n, b / 4294967296]; }
let envData = null;
function environment() {
    if (envData)
        return envData;
    const out = new Uint8Array(ENV_W * ENV_H * ENV_LEVELS * 4);
    const dirOf = (u, v) => { const phi = (u - .5) * 2 * Math.PI, th = v * Math.PI; return [Math.sin(th) * Math.cos(phi), Math.sin(th) * Math.sin(phi), Math.cos(th)]; };
    const basis = n => { const up = Math.abs(n[2]) < .999 ? [0, 0, 1] : [1, 0, 0], t = unit(cross(up, n)); return [t, cross(n, t)]; };
    const store = (level, x, y, c) => { const m = Math.min(1, Math.max(c[0], c[1], c[2], 1e-6) / RGBM), q = Math.ceil(m * 255) / 255, i = ((level * ENV_H + y) * ENV_W + x) * 4; out[i] = Math.min(255, Math.round(c[0] / (q * RGBM) * 255)); out[i + 1] = Math.min(255, Math.round(c[1] / (q * RGBM) * 255)); out[i + 2] = Math.min(255, Math.round(c[2] / (q * RGBM) * 255)); out[i + 3] = Math.round(q * 255); };
    for (let level = 0; level < 7; level++) {
        const rough = level / 5, a = Math.max(.02, rough * rough), samples = level === 0 ? 4 : level === 6 ? 160 : 48 + level * 24;
        for (let y = 0; y < ENV_H; y++)
            for (let x = 0; x < ENV_W; x++) {
                const n = dirOf((x + .5) / ENV_W, (y + .5) / ENV_H), [t, b] = basis(n), c = [0, 0, 0];
                let wsum = 0;
                for (let s = 0; s < samples; s++) {
                    const [e1, e2] = hammersley(s, samples), phi = 2 * Math.PI * e2;
                    let l;
                    if (level === 0) {
                        l = unit(dirOf((x + .25 + .5 * (s & 1)) / ENV_W, (y + .25 + .5 * (s >> 1)) / ENV_H));
                    }
                    else if (level === 6) {
                        const r = Math.sqrt(e1), zz = Math.sqrt(1 - e1);
                        l = [0, 1, 2].map(k => t[k] * r * Math.cos(phi) + b[k] * r * Math.sin(phi) + n[k] * zz);
                    }
                    else {
                        const ct = Math.sqrt((1 - e1) / (1 + (a * a - 1) * e1)), st = Math.sqrt(1 - ct * ct), hv = [0, 1, 2].map(k => t[k] * st * Math.cos(phi) + b[k] * st * Math.sin(phi) + n[k] * ct), d = 2 * dot(n, hv);
                        l = hv.map((v, k) => d * v - n[k]);
                        if (dot(n, l) <= 0)
                            continue;
                    }
                    const w = level === 0 || level === 6 ? 1 : dot(n, l), r = envRadiance(...l);
                    c[0] += r[0] * w; c[1] += r[1] * w; c[2] += r[2] * w; wsum += w;
                }
                store(level, x, y, c.map(v => v / (wsum || 1)));
            }
    }
    return envData = out;
}
// ---------------------------------------------------------------------------------------------------------------
// Shaders: GLSL ES 1.00, lifted to 3.00 for WebGL2 with a small prefix.
const PACK = 'vec4 pack(float v){vec4 e=fract(v*vec4(1.,255.,65025.,16581375.));e-=e.yzww*vec4(1./255.,1./255.,1./255.,0.);return e;}float unpack(vec4 c){return dot(c,vec4(1.,1./255.,1./65025.,1./16581375.));}';
const VS_MAIN = `attribute vec3 aPos;attribute vec3 aNrm;attribute vec3 aCol;attribute vec2 aUv;uniform mat4 uMVP;uniform mat4 uModel;varying vec3 vPos;varying vec3 vNrm;varying vec3 vCol;varying vec2 vUv;
void main(){vec4 w=uModel*vec4(aPos,1.);vPos=w.xyz;vNrm=(uModel*vec4(aNrm,0.)).xyz;vCol=aCol;vUv=aUv;gl_Position=uMVP*w;}`;
// A material's own images (world/surface-maps.js: the rule the 3D app's viewport draws by): a colour image (sRGB, its
// alpha a cut-out below uAlphaCut), a normal image (OpenGL's convention, in the surface's frame from the derivatives of
// its coordinates), roughness (g), metalness (b) and occlusion (r), each multiplying the material's own value; uOpacity
// below 1 is see-through glass. uCut (world/view.js cutAt): what is above that height is not drawn (0: nothing is cut).
const SURFACE = `varying vec2 vUv;uniform sampler2D uMapCol;uniform sampler2D uMapNrm;uniform sampler2D uMapRough;uniform sampler2D uMapMetal;uniform sampler2D uMapAo;
uniform vec4 uHas;uniform float uHasAo;uniform float uAlphaCut;uniform float uOpacity;uniform float uCut;
vec4 surfaceCol(){return uHas.x>0.?texture2D(uMapCol,vUv):vec4(1.);}`;
// uFade (studio backdrop): the floor turns into the background colour uBack between radius z and w round (x, y); off when
// w is 0. A fading floor reflects no environment: at a grazing view it would mirror the room's ceiling panels as bands.
const FADE = 'uniform vec4 uFade;uniform vec3 uBack;vec3 fade(vec3 o){return uFade.w>0.?mix(o,uBack,smoothstep(uFade.z,uFade.w,length(vPos.xy-uFade.xy))):o;}';
// uGrid (grid backdrop): the floor is the background colour with cell lines every x mm and section lines every y mm,
// each about a pixel wide, gone where a pixel spans a large share of a cell (no moiré far away); z: the floor's shade
// under the key light's shadow, 0..1. Off when w is 0.
const GRID = `uniform vec4 uGrid;uniform vec3 uCellCol;uniform vec3 uSectCol;
float gridLine(vec2 p,float size,float px){vec2 g=abs(fract(p/size+.5)-.5)*size;
#ifdef HAS_DERIV
vec2 w=fwidth(p)*px;
#else
vec2 w=vec2(size*.012*px);
#endif
vec2 l=1.-smoothstep(vec2(0.),w,g);return max(l.x,l.y)*(1.-smoothstep(.06,.25,max(w.x,w.y)/(px*size)));}
vec3 grid(vec3 floorCol){vec3 o=mix(floorCol,uCellCol,gridLine(vPos.xy,uGrid.x,1.)*.9);return mix(o,uSectCol,gridLine(vPos.xy,uGrid.y,1.4));}`;
// Lamps (setLamps): up to four point lights at what glows from a run's records (pose.js glowLamps), each of its glow's
// colour and strength, falling off as 1 / (1 + (r / 250 mm)^2). Black when the scene has none.
const LAMPS = 'uniform vec3 uLampPos[4];uniform vec3 uLampCol[4];const float LAMP=10.;const float LAMP_R2=62500.;';
const FS_FAST = `varying vec3 vPos;varying vec3 vNrm;varying vec3 vCol;uniform float uSel;uniform float uEmit;uniform vec3 uGlow;${FADE}${GRID}${LAMPS}${SURFACE}
void main(){if(uCut>0.&&vPos.z>uCut)discard;vec4 sc=surfaceCol();if(sc.a<uAlphaCut)discard;vec3 N=normalize(vNrm);vec3 c=pow(vCol*pow(sc.rgb,vec3(2.2)),vec3(1./2.2));c=mix(c,vec3(.48,1.,.70),.45*uSel);float key=abs(dot(N,normalize(vec3(-.45,-.7,.9)))),fill=abs(dot(N,normalize(vec3(.7,.35,.25)))),sky=.5+.5*N.z;
vec3 o=uEmit>0.?vec3(1.):c*(.24+.28*sky+.52*key+.16*fill)+uGlow;
for(int i=0;i<4;i++){vec3 d=uLampPos[i]-vPos;float r2=max(dot(d,d),1.);o+=uEmit>0.?vec3(0.):c*uLampCol[i]*(.08*LAMP*max(dot(N,d*inversesqrt(r2)),0.)/(1.+r2/LAMP_R2));}
if(uGrid.w>0.)o=grid(uBack);
gl_FragColor=vec4(fade(o),uOpacity);}`;
const FS_REAL = `varying vec3 vPos;varying vec3 vNrm;varying vec3 vCol;
uniform vec3 uEye;uniform sampler2D uBumpTex;uniform sampler2D uVaryTex;uniform sampler2D uEnv;uniform sampler2D uShadow;uniform sampler2D uSky;
uniform float uTile;uniform float uVaryTile;uniform float uBump;uniform vec4 uVary;uniform float uMetal;uniform float uRough;uniform float uEmit;uniform float uProxy;uniform float uSel;uniform float uBrush;
uniform mat4 uShadowMat;uniform float uShadowTexel;uniform float uShadowUV;uniform float uShadowBias;uniform mat4 uSkyMat;uniform float uSkyRange;uniform float uSkyTexel;uniform float uMaps;
uniform vec3 uKeyDir;uniform vec3 uKeyCol;uniform vec3 uFillDir[4];uniform vec3 uFillCol[4];uniform float uExposure;uniform float uAmbient;uniform vec3 uGlow;
const float PI=3.14159265;const float GLOW=4.;${PACK}${FADE}${GRID}${LAMPS}${SURFACE}
#ifdef HAS_DERIV
vec3 mapNormal(vec3 N,vec3 p,vec2 uv,vec3 m){vec3 dp1=dFdx(p),dp2=dFdy(p);vec2 du1=dFdx(uv),du2=dFdy(uv);vec3 p2=cross(dp2,N),p1=cross(N,dp1);vec3 T=p2*du1.x+p1*du2.x,B=p2*du1.y+p1*du2.y;float k=inversesqrt(max(max(dot(T,T),dot(B,B)),1e-20));return normalize(T*k*m.x+B*k*m.y+N*m.z);}
#endif
vec3 envAt(vec3 d,float level){float u=atan(d.y,d.x)*(.5/PI)+.5;float v=clamp(acos(clamp(d.z,-1.,1.))/PI,.6/${ENV_H}.,1.-.6/${ENV_H}.);vec4 c=texture2D(uEnv,vec2(u,(level+v)/${ENV_LEVELS}.));return c.rgb*c.a*${RGBM}.;}
vec3 envSpec(vec3 R,float r){float l=clamp(r*5.,0.,5.);float l0=floor(l);return mix(envAt(R,l0),envAt(R,min(l0+1.,5.)),l-l0);}
vec2 envBRDF(float r,float NdV){vec4 r4=r*vec4(-1.,-.0275,-.572,.022)+vec4(1.,.0425,1.04,-.04);float a=min(r4.x*r4.x,exp2(-9.28*NdV))*r4.x+r4.y;return vec2(-1.04,1.04)*a+r4.zw;}
float shadowAt(vec3 P,vec3 Ng){vec3 c=(uShadowMat*vec4(P+Ng*(uShadowTexel*1.5),1.)).xyz*.5+.5;if(c.x<0.||c.x>1.||c.y<0.||c.y>1.||c.z>1.)return 1.;float s=0.;
for(int i=0;i<16;i++){float fi=float(i);float r=sqrt((fi+.5)/16.)*2.6;float a=fi*2.39996;vec2 o=vec2(cos(a),sin(a))*r*uShadowUV;s+=step(c.z-uShadowBias,unpack(texture2D(uShadow,c.xy+o)));}return s/16.;}
float skyCover(vec3 P,vec3 N){vec3 c=(uSkyMat*vec4(P+N*20.,1.)).xyz*.5+.5;if(c.x<0.||c.x>1.||c.y<0.||c.y>1.)return 0.;float s=0.;
for(int i=0;i<10;i++){float fi=float(i);float r=sqrt((fi+.5)/10.)*uSkyTexel;float a=fi*2.39996+.7;float d=unpack(texture2D(uSky,c.xy+vec2(cos(a),sin(a))*r));float above=(c.z-d)*uSkyRange;s+=step(25.,above)*exp(-above/1800.);}return s/10.;}
vec4 tri(sampler2D t,vec3 p,vec3 w){return w.x*texture2D(t,p.yz)+w.y*texture2D(t,p.xz)+w.z*texture2D(t,p.xy);}
vec3 aces(vec3 x){return clamp(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14),0.,1.);}
float ggx(float NdH,float a){float a2=a*a;float d=NdH*NdH*(a2-1.)+1.;return a2/(PI*d*d);}
float vis(float NdL,float NdV,float r){float k=(r+1.)*(r+1.)/8.;return 1./((NdL*(1.-k)+k)*(NdV*(1.-k)+k)*4.);}
vec3 light(vec3 N,vec3 V,vec3 L,vec3 col,vec3 diff,vec3 F0,float r,float spread){float NdL=max(dot(N,L),0.);if(NdL<=0.)return vec3(0.);vec3 H=normalize(L+V);float NdV=max(dot(N,V),1e-3);float a=clamp(r*r+spread,.002,1.);
vec3 F=F0+(1.-F0)*pow(1.-max(dot(V,H),0.),5.);return (diff*(1.-F)/PI+ggx(max(dot(N,H),0.),a)*vis(NdL,NdV,r)*F)*col*NdL;}
void main(){
if(uCut>0.&&vPos.z>uCut)discard;vec4 sc=surfaceCol();if(sc.a<uAlphaCut)discard;
vec3 V=normalize(uEye-vPos);vec3 Ng=normalize(vNrm);if(dot(Ng,V)<0.)Ng=-Ng;
vec3 w=pow(abs(Ng),vec3(6.));w/=w.x+w.y+w.z;
float bump=uBump;float lost=0.;
#ifdef HAS_DERIV
vec3 fw0=fwidth(vPos);float mmpx=max(max(fw0.x,fw0.y),fw0.z);float detail=clamp(uTile/(mmpx*48.),0.,1.);lost=uBump*(1.-detail);bump*=detail;
#endif
vec3 p=vPos/uTile;vec4 bx=texture2D(uBumpTex,p.yz),by=texture2D(uBumpTex,p.xz),bz=texture2D(uBumpTex,p.xy);vec4 b=w.x*bx+w.y*by+w.z*bz;
vec3 N=normalize(Ng+bump*(w.x*vec3(0.,bx.rg*2.-1.)+w.y*vec3(by.r*2.-1.,0.,by.g*2.-1.)+w.z*vec3(bz.rg*2.-1.,0.)));
#ifdef HAS_DERIV
if(uHas.y>0.)N=mapNormal(N,vPos,vUv,texture2D(uMapNrm,vUv).rgb*2.-1.);
#endif
vec4 va=tri(uVaryTex,vPos/uVaryTile,w);
vec4 vam=tri(uVaryTex,vPos/(max(uVaryTile,200.)*4.3),w);
float hasTex=step(.5,uHas.x+uHas.y+uHas.z+uHas.w);
float mVar=mix(uVary.x,.11*(1.-uEmit),hasTex);
float gVar=mix(uVary.y,.22*(1.-uEmit),hasTex);
float rVar=mix(uVary.z,.18*(1.-uEmit),hasTex);
vec3 albedo=vCol*pow(sc.rgb,vec3(2.2))*(1.+mVar*(va.r-.5)*1.9+mVar*.65*(vam.g-.5));
albedo=mix(albedo,albedo*vec3(.52,.47,.40),gVar*clamp(va.b*.7+vam.b*.55,0.,1.));
float rough=clamp(uRough*(uHas.z>0.?texture2D(uMapRough,vUv).g:1.)*(1.+rVar*(va.g-.5)*1.5+rVar*.6*(vam.r-.5)+uBrush*(b.b-.5)*1.35)+lost*.18,.04,1.);
float metal=uMetal*(uHas.w>0.?texture2D(uMapMetal,vUv).b:1.);
#ifdef HAS_DERIV
vec3 dn=fwidth(Ng);float edgeWear=clamp(dot(dn,dn)*1.8,0.,1.);rough=max(rough,min(.58,pow(dot(dn,dn),.3)*.85));
albedo=mix(albedo,mix(albedo*1.12,vec3(.78,.80,.82),metal*.45+.15),edgeWear*.18*(1.-uEmit));
#endif
#ifdef HAS_DERIV
if(uProxy>0.){vec3 fw=fwidth(vPos);float px=max(max(fw.x,fw.y),fw.z);vec3 g=abs(fract(vPos/100.+.5)-.5)*100.;float d=min(min(g.x+w.x*99.,g.y+w.y*99.),g.z+w.z*99.);
float line=(1.-smoothstep(.4+px*.5,.9+px*1.5,d))*(1.-smoothstep(5.,12.,px));albedo*=1.-.13*line;}
#endif
albedo=mix(albedo,vec3(.23,1.,.42),.08*uSel);
vec3 F0=mix(vec3(.04),albedo,metal);vec3 diff=albedo*(1.-metal);
float NdV=max(dot(N,V),1e-3);
float sh=uMaps>0.?shadowAt(vPos,Ng):1.;float cover=uMaps>0.?skyCover(vPos,Ng):0.;float ao=(1.-.5*cover)*(uHasAo>0.?texture2D(uMapAo,vUv).r:1.);
vec3 col=light(N,V,uKeyDir,uKeyCol*sh,diff,F0,rough,.05);
for(int i=0;i<4;i++)col+=light(N,V,uFillDir[i],uFillCol[i]*(1.-.35*cover),diff,F0,rough,.12);
for(int i=0;i<4;i++){vec3 d=uLampPos[i]-vPos;float r2=max(dot(d,d),1.);col+=light(N,V,d*inversesqrt(r2),uLampCol[i]*(LAMP/(1.+r2/LAMP_R2)),diff,F0,rough,.1);}
vec3 R=reflect(-V,N);float horizon=clamp(1.+dot(R,Ng),0.,1.);
vec2 eb=envBRDF(rough,NdV);
col+=diff*envAt(N,6.)*ao*uAmbient+(uFade.w>0.?vec3(0.):envSpec(R,rough)*(F0*eb.x+eb.y)*ao*horizon*horizon);
col+=vCol*uEmit+uGlow*GLOW;
col+=vec3(.23,1.,.42)*uSel*(.02+.35*pow(1.-NdV,3.));
vec3 o=pow(aces(col*uExposure),vec3(1./2.2));
if(uGrid.w>0.)o=grid(uBack*(1.-uGrid.z*(1.-sh))*(1.-.3*cover));
o=fade(o);o+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.;
gl_FragColor=vec4(o,uOpacity);}`;
const VS_DEPTH = 'attribute vec3 aPos;uniform mat4 uMVP;uniform mat4 uModel;void main(){gl_Position=uMVP*uModel*vec4(aPos,1.);}';
// A ghost (setGhost): one translucent colour, lighter where the surface turns from the eye (a rim), unlit otherwise.
const FS_GHOST = `varying vec3 vPos;varying vec3 vNrm;varying vec3 vCol;uniform vec4 uGhost;uniform vec3 uEye;
void main(){vec3 N=normalize(vNrm);vec3 V=normalize(uEye-vPos);float rim=pow(1.-abs(dot(N,V)),2.);gl_FragColor=vec4(uGhost.rgb*(.75+.6*rim),uGhost.a*(.7+.9*rim));}`;
const FS_DEPTH = PACK + 'void main(){gl_FragColor=pack(gl_FragCoord.z);}';
const VS_OUTLINE = `attribute vec3 aPos;attribute vec3 aNrm;uniform mat4 uMVP;uniform mat4 uModel;uniform vec2 uPx;void main(){mat4 mvp=uMVP*uModel;vec4 c=mvp*vec4(aPos,1.);vec2 n=(mvp*vec4(aNrm,0.)).xy;float l=length(n);gl_Position=c+vec4(l>1e-6?n/l*uPx*c.w:vec2(0.),0.,0.);}`;
const FS_OUTLINE = 'void main(){gl_FragColor=vec4(.60,1.,.76,1.);}';
// Screen-space ambient occlusion (WebGL2 only): hemisphere samples reconstructed from the resolved depth buffer.
const VS_QUAD = 'attribute vec2 aPos;varying vec2 vUv;void main(){vUv=aPos*.5+.5;gl_Position=vec4(aPos,0.,1.);}';
const FS_SSAO = `varying vec2 vUv;uniform sampler2D uDepth;uniform mat4 uInvProj;uniform mat4 uProj;uniform vec2 uTexel;
vec3 viewAt(vec2 uv){float d=texture2D(uDepth,uv).r;vec4 p=uInvProj*vec4(vec3(uv,d)*2.-1.,1.);return p.xyz/p.w;}
void main(){float d=texture2D(uDepth,vUv).r;if(d>=1.){gl_FragColor=vec4(1.);return;}vec3 P=viewAt(vUv);
vec3 N=normalize(cross(viewAt(vUv+vec2(uTexel.x,0.))-P,viewAt(vUv+vec2(0.,uTexel.y))-P));if(dot(N,P)>0.)N=-N;
float rad=52.+.024*-P.z;vec2 cell=mod(floor(gl_FragCoord.xy),4.);float a0=(cell.x*4.+cell.y+.5)/16.*6.2832;float occ=0.;
for(int i=0;i<16;i++){float fi=float(i);float a=a0+fi*2.39996;float z=.16+.84*(fi+.5)/16.;float r=sqrt(1.-z*z);vec3 h=vec3(cos(a)*r,sin(a)*r,z);
vec3 t=normalize(abs(N.z)<.9?cross(N,vec3(0.,0.,1.)):cross(N,vec3(1.,0.,0.)));vec3 s=P+(t*h.x+cross(N,t)*h.y+N*h.z)*rad*mix(.18,1.,fi/16.);
vec4 q=uProj*vec4(s,1.);vec2 uv=q.xy/q.w*.5+.5;float sz=viewAt(uv).z;occ+=step(s.z+rad*.08,sz)*smoothstep(0.,1.,rad/max(abs(P.z-sz),1.));}
gl_FragColor=vec4(vec3(clamp(1.-occ/11.,0.,1.)),1.);}`;
// Compose: FXAA (when the scene was not multisampled), blurred AO mostly on darker tones, a subtle vignette.
const FS_COMPOSE = `varying vec2 vUv;uniform sampler2D uColor;uniform sampler2D uAO;uniform vec2 uAOTexel;uniform vec2 uPx;uniform float uAOOn;uniform float uFXAA;uniform float uVignette;
float lum(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec3 fxaa(vec2 uv){vec3 m=texture2D(uColor,uv).rgb;if(uFXAA<.5)return m;vec3 nw=texture2D(uColor,uv+vec2(-1.,-1.)*uPx).rgb,ne=texture2D(uColor,uv+vec2(1.,-1.)*uPx).rgb,sw=texture2D(uColor,uv+vec2(-1.,1.)*uPx).rgb,se=texture2D(uColor,uv+vec2(1.,1.)*uPx).rgb;
float lNW=lum(nw),lNE=lum(ne),lSW=lum(sw),lSE=lum(se),lM=lum(m);float lo=min(lM,min(min(lNW,lNE),min(lSW,lSE))),hi=max(lM,max(max(lNW,lNE),max(lSW,lSE)));if(hi-lo<max(.04,hi*.12))return m;
vec2 d=vec2(-((lNW+lNE)-(lSW+lSE)),(lNW+lSW)-(lNE+lSE));float red=max((lNW+lNE+lSW+lSE)*.03125,1./128.);d=clamp(d/(min(abs(d.x),abs(d.y))+red),-8.,8.)*uPx;
vec3 a=.5*(texture2D(uColor,uv+d*(1./3.-.5)).rgb+texture2D(uColor,uv+d*(2./3.-.5)).rgb);vec3 b=a*.5+.25*(texture2D(uColor,uv-d*.5).rgb+texture2D(uColor,uv+d*.5).rgb);float lb=lum(b);return lb<lo||lb>hi?a:b;}
void main(){vec3 c=fxaa(vUv);if(uAOOn>0.){float ao=0.;for(int x=-1;x<=2;x++)for(int y=-1;y<=2;y++)ao+=texture2D(uAO,vUv+(vec2(float(x),float(y))-.5)*uAOTexel).r;ao/=16.;c*=mix(1.,ao,uAOOn*(1.-.5*lum(c)));}
vec2 v=vUv-.5;c*=1.-uVignette*dot(v,v);gl_FragColor=vec4(c,1.);}`;
/** Two-finger gesture step: centroid motion (screen px) and spread ratio (> 1 = fingers apart = zoom in). */
export function twoFinger([a0, b0], [a1, b1]) {
    const spread = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), s0 = spread(a0, b0), s1 = spread(a1, b1);
    return { dx: (a1.x + b1.x - a0.x - b0.x) / 2, dy: (a1.y + b1.y - a0.y - b0.y) / 2, scale: s0 > 1 && s1 > 1 ? s1 / s0 : 1 };
}
/** Grab-the-world pan: the scene follows the pointer (a drag to the right moves what is under the cursor to the right). */
export function panView(state, dx, dy) {
    const s = state.distance / 800, y = state.yaw;
    state.target[0] += (Math.sin(y) * dx - Math.cos(y) * dy) * s;
    state.target[1] += (-Math.cos(y) * dx - Math.sin(y) * dy) * s;
}
/**
 * Where the camera stands for a view state. A frame draws from it; a click and a ray read it from the state too, so
 * they are right before the first frame is drawn (a view whose models still load) and after a drag not drawn yet.
 */
const eyeOf = ({ yaw, pitch, distance, target }) => [target[0] + distance * Math.cos(pitch) * Math.cos(yaw), target[1] + distance * Math.cos(pitch) * Math.sin(yaw), target[2] + distance * Math.sin(pitch)];
export class SceneView {
    constructor(canvas, { onPick = () => { }, state, onState = () => { }, room = null, quality, walls, backdrop = 'room', caption = true, still = false } = {}) {
        this.canvas = canvas;
        // A still view (a file's picture, previews.js) takes no input: each draw is its full quality, never a software
        // rasterizer's fast frame, so a picture does not depend on what last asked for a redraw (a resize, a theme change).
        this.still = still;
        this.onPick = onPick;
        this.onState = onState;
        this.state = state ?? { yaw: -1.3, pitch: .30, distance: 8500, target: [0, 500, 1050] };
        this.items = [];
        this.groups = [];
        this.posedBuffers = new WeakMap();
        this.posedAll = new Set();
        // Posed overlays (tool markers from streams, core/pose.js): replaced often, never fitted, no shadows.
        this.overlay = [];
        this.overlayGroups = [];
        this.room = [];
        this.roomGroups = [];
        this.selected = null;
        this.listeners = [];
        const prefs = scenePrefs();
        this.quality = quality === 'fast' || quality === 'realistic' ? quality : prefs.quality;
        this.showRoom = typeof walls === 'boolean' ? walls : prefs.room;
        this.studio = backdrop === 'studio';
        // The grid backdrop: a dark floor ruled in cells and sections that fades into the background, as on the
        // simulation embeds of the public pages. It has a floor like the studio and no walls.
        this.grid = backdrop === 'grid';
        // The ghost: translucent meshes of a predicted pose (setGhost), drawn over the scene; never picked or fitted.
        this.ghost = [];
        this.ghostGroups = [];
        // The lamps (setLamps) as the shaders read them: four positions and four colours, black when unused.
        this.lampPos = new Float32Array(12);
        this.lampCol = new Float32Array(12);
        // A material's own images (renderMaterial's `surface`): the textures made of them, by image or ref; null while a
        // ref is read. `readImage(ref)` decodes a ref (setImageReader). `cutMm`: the view's cut (setCut, world/view.js).
        this.surfaceTextures = new Map();
        this.readImage = null;
        this.cutMm = null;
        // What a recorded journey reads of the view and sets on it (as the 3D app's `__threed`): look from `eye` at `at` (mm).
        Object.defineProperty(canvas, '__scene', { configurable: true, enumerable: false, value: {
                look: (eye, at) => {
                    const d = sub(eye, at), r = Math.hypot(...d) || 1;
                    Object.assign(this.state, { yaw: Math.atan2(d[1], d[0]), pitch: Math.asin(Math.max(-1, Math.min(1, d[2] / r))), distance: r, target: [...at] });
                    this.draw();
                },
                state: () => structuredClone(this.state),
                textures: () => [...this.surfaceTextures.values()].filter(Boolean).length,
            } });
        // The studio's background and floor ({ back, floor }: RGB 0..1, as STUDIO_BACKGROUND), or null for the light studio. A picture takes
        // the shell's own surface colour (previews.js), so it sits on its tile in either theme.
        this.tone = null;
        // The CPU renderer says so in a corner of the view; a picture of a file (previews.js) is not a view.
        this.caption = caption;
        const attrs = { alpha: false, preserveDrawingBuffer: true, stencil: true, depth: true };
        let gl = canvas.getContext('webgl2', { ...attrs, antialias: false });
        this.gl2 = !!gl;
        if (!gl)
            gl = canvas.getContext('webgl', { ...attrs, antialias: true });
        this.gl = gl;
        this.cpu = gl ? null : canvas.getContext('2d');
        if (!gl && !this.cpu)
            throw Error(l10n('workbench.ui.canvas-rendering-unavailable', 'Canvas rendering unavailable'));
        if (gl)
            this.initGL();
        canvas.dataset.renderer = gl ? (this.gl2 ? 'webgl2' : 'webgl1') : 'cpu';
        if (room || this.studio || this.grid) {
            this.room = this.studio || this.grid ? this.floorMeshes() : roomMeshes(room);
            this.roomGroups = this.upload(this.room);
        }
        const listen = (type, fn, opts) => { canvas.addEventListener(type, fn, opts); this.listeners.push(() => canvas.removeEventListener(type, fn, opts)); };
        // Pointers down on the canvas, by id. One pointer orbits (shift or right button pans). Two fingers pan by their
        // centroid and pinch-zoom by their spread. A press that barely moved and was not in a two-finger gesture picks.
        const down = new Map();
        let moved = 0, multi = false;
        // Handles (setHandles): a press on an overlay mark the handler takes (a camera's mark) moves it, in any mode.
        // These listeners come first: a handle drawn in front of a body is what the press meant.
        listen('pointerdown', e => { if (!this.handles || e.button !== 0 || e.shiftKey || down.size || this.dragging || this.handling)
            return; const hit = this.handleAt(e); if (!hit || !this.handles.grab(hit, e))
            return; e.stopImmediatePropagation(); canvas.setPointerCapture(e.pointerId); this.handling = { pointerId: e.pointerId }; canvas.dataset.handle = hit.id; });
        listen('pointermove', e => { const d = this.handling; if (!d || d.pointerId !== e.pointerId)
            return; e.stopImmediatePropagation(); this.handles.move(e); });
        const endHandle = e => { const d = this.handling; if (!d || d.pointerId !== e.pointerId)
            return; e.stopImmediatePropagation(); this.handling = null; delete canvas.dataset.handle; this.handles?.release(e, e.type === 'pointercancel'); };
        listen('pointerup', endHandle);
        listen('pointercancel', endHandle);
        // A handle under the pointer shows it can be grabbed (the cursor), once per frame.
        let overHandle = 0;
        listen('pointermove', e => { if (!this.handles || this.handling || e.buttons)
            return; cancelAnimationFrame(overHandle); overHandle = requestAnimationFrame(() => { const hit = this.handles && this.handleAt(e); canvas.style.cursor = hit ? 'grab' : ''; }); });
        // Force dragging (setDrag): a press on a body grabs it (no orbit). The pointer then moves a target on the
        // camera-facing plane through the grab point. These listeners come first and stop the event, so orbit, pan and
        // pick never see a drag's pointer.
        // Touch (setTouch): a second finger lets go of what the first held (the handler's cancel: nothing is seated), and
        // the two then pinch and pan as any two fingers do.
        listen('pointerdown', e => { const d = this.dragging; if (!d || !this.touch || d.pointerId === e.pointerId)
            return; this.dragging = null; this.drag?.cancel ? this.drag.cancel() : this.drag?.release(); down.set(d.pointerId, { x: d.x, y: d.y, button: 0 }); multi = true; this.requestDraw(); });
        listen('pointerdown', e => { if (!this.drag || e.button !== 0 || e.shiftKey || down.size || this.dragging)
            return; const hit = this.pressAt(e, { pins: this.drag.pins?.() ?? [] }); if (!hit ? (this.drag.miss?.(), true) : !this.drag.grab(hit))
            return; e.stopImmediatePropagation(); canvas.setPointerCapture(e.pointerId); this.dragging = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, point: hit.point, normal: unit(sub(this.state.target, eyeOf(this.state))) }; this.requestDraw(); });
        listen('pointermove', e => { const d = this.dragging; if (!d || d.pointerId !== e.pointerId)
            return; e.stopImmediatePropagation(); d.x = e.clientX; d.y = e.clientY; const target = this.rayPlane(e, d.point, d.normal); if (target)
            this.drag.move(target); });
        const endDrag = e => { const d = this.dragging; if (!d || d.pointerId !== e.pointerId)
            return; e.stopImmediatePropagation(); this.dragging = null; this.drag?.release(); this.requestDraw(); };
        // Force dragging shows what a press would grab: the handler's `hover(hit)` names it (or null), once per frame.
        let hovering = 0;
        listen('pointermove', e => { if (!this.drag?.hover || this.dragging || e.buttons)
            return; cancelAnimationFrame(hovering); hovering = requestAnimationFrame(() => { const hit = this.drag && this.pressAt(e, { pins: this.drag.pins?.() ?? [] }); this.setHover(this.drag?.hover(hit) ?? null); }); });
        listen('pointerleave', () => { cancelAnimationFrame(hovering); this.setHover(null); });
        listen('pointerup', endDrag);
        listen('pointercancel', endDrag);
        const pan = (dx, dy) => panView(this.state, dx, dy);
        const zoom = factor => { this.state.distance = Math.max(8, Math.min(60000, this.state.distance * factor)); };
        const release = e => { down.delete(e.pointerId); if (!down.size) {
            multi = false;
            this.onState(structuredClone(this.state));
        } };
        listen('pointerdown', e => { canvas.setPointerCapture(e.pointerId); if (!down.size)
            moved = 0; down.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button }); if (down.size > 1)
            multi = true; });
        listen('pointermove', e => { const p = down.get(e.pointerId); if (!p)
            return; if (down.size >= 2) {
            const [a, b] = [...down.entries()].slice(0, 2), before = [a[1], b[1]].map(q => ({ ...q })), after = before.map((q, i) => [a, b][i][0] === e.pointerId ? { x: e.clientX, y: e.clientY } : q);
            const g = twoFinger(before, after);
            pan(g.dx, g.dy);
            zoom(1 / g.scale);
        }
        else {
            const dx = e.clientX - p.x, dy = e.clientY - p.y;
            moved += Math.abs(dx) + Math.abs(dy);
            if (e.shiftKey || p.button === 2)
                pan(dx, dy);
            else {
                this.state.yaw -= dx * .006;
                this.state.pitch = Math.max(.06, Math.min(1.5, this.state.pitch + dy * .006));
            }
        } p.x = e.clientX; p.y = e.clientY; this.requestDraw(); });
        listen('pointerup', e => { if (down.has(e.pointerId) && down.size === 1 && !multi && moved < 5)
            this.pick(e); release(e); });
        listen('pointercancel', release);
        listen('contextmenu', e => e.preventDefault());
        if (gl) {
            // A lost context (driver reset, browser context cap) draws nothing until restored; then rebuild everything.
            listen('webglcontextlost', e => { e.preventDefault(); this.lost = true; clearTimeout(this.refine); });
            listen('webglcontextrestored', () => { this.lost = false; this.surfaceTextures.clear(); this.white = null; this.initGL(); this.freePosed(); this.groups = this.upload(this.items); this.overlayGroups = this.upload(this.overlay); this.ghostGroups = this.upload(this.ghost); this.roomGroups = this.upload(this.room); this.draw(); });
        }
        const detachGestures = attachTrackpadGestures(canvas, {
            onZoom: factor => {
                this.state.distance = Math.max(8, Math.min(60000, this.state.distance / factor));
                this.requestDraw();
                this.onState(structuredClone(this.state));
            },
            onPan: (dx, dy, e) => {
                if (e.shiftKey || e.deltaX !== 0) {
                    this.state.yaw -= dx * .006;
                    this.state.pitch = Math.max(.06, Math.min(1.5, this.state.pitch - dy * .006));
                } else {
                    this.state.distance = Math.max(8, Math.min(60000, this.state.distance * Math.exp(-dy * .001)));
                }
                this.requestDraw();
                this.onState(structuredClone(this.state));
            },
        });
        this.off.push(detachGestures);
        this.resize = new ResizeObserver(() => this.requestDraw(SETTLE_MS));
        this.resize.observe(canvas);
        this.theme = new MutationObserver(() => this.requestDraw(SETTLE_MS));
        this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    initGL() {
        const gl = this.gl, gl2 = this.gl2;
        this.deriv = gl2 || !!gl.getExtension('OES_standard_derivatives');
        this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
        this.uintIndex = gl2 || !!gl.getExtension('OES_element_index_uint');
        const compile = (vsrc, fsrc, attribs = ['aPos', 'aNrm', 'aCol', 'aUv']) => {
            const vh = gl2 ? '#version 300 es\n#define attribute in\n#define varying out\nprecision highp float;\n' : 'precision highp float;\n';
            const fh = gl2 ? '#version 300 es\nprecision highp float;\n#define varying in\n#define texture2D texture\nout highp vec4 fragOut;\n#define gl_FragColor fragOut\n#define HAS_DERIV 1\n' : (this.deriv ? '#extension GL_OES_standard_derivatives : enable\n#define HAS_DERIV 1\n' : '') + 'precision highp float;\n';
            const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
                throw Error(gl.getShaderInfoLog(s)); return s; };
            const vs = shader(gl.VERTEX_SHADER, vh + vsrc), fs = shader(gl.FRAGMENT_SHADER, fh + fsrc), program = gl.createProgram();
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            attribs.forEach((a, i) => gl.bindAttribLocation(program, i, a));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS))
                throw Error('shader link failed: ' + gl.getProgramInfoLog(program));
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            const locs = new Map();
            return { program, u: name => { if (!locs.has(name))
                    locs.set(name, gl.getUniformLocation(program, name)); return locs.get(name); } };
        };
        this.programs = { fast: compile(VS_MAIN, FS_FAST), depth: compile(VS_DEPTH, FS_DEPTH, ['aPos']), outline: compile(VS_OUTLINE, FS_OUTLINE, ['aPos', 'aNrm']), ghost: compile(VS_MAIN, FS_GHOST) };
        if (gl2)
            this.programs.compose = compile(VS_QUAD, FS_COMPOSE, ['aPos']);
        // Software rasterizers (SwiftShader, llvmpipe) shade each MSAA sample; give them FXAA instead.
        const info = gl.getExtension('WEBGL_debug_renderer_info'), name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
        this.software = /swiftshader|llvmpipe|softpipe|software/i.test(name);
        try {
            this.programs.real = compile(VS_MAIN, FS_REAL);
            if (gl2)
                this.programs.ssao = compile(VS_QUAD, FS_SSAO, ['aPos']);
        }
        catch (e) {
            // A GPU that cannot compile the realistic path gets the cheap one, not a blank viewport.
            console.warn('realistic renderer unavailable:', e.message);
            this.programs.real = null;
        }
        this.quadBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
        gl.enable(gl.DEPTH_TEST);
        this.textures = null;
        this.maps = null;
        this.targets = null;
    }
    /** Lazily build textures (shared CPU data, per-context GPU objects). */
    ensureTextures() {
        if (this.textures)
            return this.textures;
        const gl = this.gl, data = proceduralTextures(), make = (pixels, w, h, repeat, mips) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat === true ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); if (mips) {
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            if (this.aniso)
                gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        }
        else
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); return t; };
        this.textures = { env: make(environment(), ENV_W, ENV_H * ENV_LEVELS, 'u', false) };
        for (const k of ['brush', 'stipple', 'peel', 'fine', 'grain', 'none', 'vary'])
            this.textures[k] = make(data[k], TEX, TEX, true, true);
        return this.textures;
    }
    /** Colour+depth render target. An RGBA8 colour texture keeps WebGL1 compatibility (depth is packed). */
    target(size, old) {
        const gl = this.gl;
        if (old && old.size === size)
            return old;
        if (old) {
            gl.deleteTexture(old.tex);
            gl.deleteRenderbuffer(old.depth);
            gl.deleteFramebuffer(old.fb);
        }
        const tex = gl.createTexture(), fb = gl.createFramebuffer(), depth = gl.createRenderbuffer();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
            gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { tex, fb, depth, size };
    }
    /** Static light maps: render once per mesh set, not per frame (the lights do not move). */
    ensureMaps() {
        if (this.maps?.valid)
            return this.maps;
        const cut = this.cutNow ?? 0, gl = this.gl, casters = cut ? this.groups.filter(g => g.bounds.min[2] < cut) : this.groups;
        const max = gl.getParameter(gl.MAX_TEXTURE_SIZE), shadowSize = Math.min(2048, max), skySize = Math.min(1024, max);
        const maps = this.maps = { ...(this.maps ?? {}), valid: true, cut };
        maps.shadow = this.target(shadowSize, maps.shadow);
        maps.sky = this.target(skySize, maps.sky);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const g of casters)
            for (let a = 0; a < 3; a++) {
                lo[a] = Math.min(lo[a], g.bounds.min[a]);
                hi[a] = Math.max(hi[a], g.bounds.max[a]);
            }
        if (!casters.length) {
            lo.fill(-1);
            hi.fill(1);
        }
        const center = lo.map((v, i) => (v + hi[i]) / 2), radius = Math.max(1, Math.hypot(...sub(hi, lo)) / 2);
        // Key light: an orthographic frustum fitted to the caster bounds as seen from the light.
        const view = look(center.map((v, i) => v + LIGHTS.key[i] * radius * 2), center), corners = [];
        for (const x of [lo[0], hi[0]])
            for (const y of [lo[1], hi[1]])
                for (const z of [lo[2], hi[2]])
                    corners.push(apply(view, [x, y, z]));
        const cl = [0, 1, 2].map(a => Math.min(...corners.map(c => c[a]))), ch = [0, 1, 2].map(a => Math.max(...corners.map(c => c[a])));
        const pad = radius * .02;
        maps.shadowMat = mul(ortho(cl[0] - pad, ch[0] + pad, cl[1] - pad, ch[1] + pad, -ch[2] - pad, -cl[2] + pad), view);
        maps.shadowBias = 2.5 / (ch[2] - cl[2] + 2 * pad);
        maps.shadowTexel = Math.max(ch[0] - cl[0], ch[1] - cl[1]) / shadowSize;
        // Sky cover: straight down; the stored depth is the highest caster surface above each point.
        const top = hi[2] + 10, skyView = look([center[0], center[1], top], [center[0], center[1], top - 1], [0, 1, 0]), m = 700;
        const half = Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 2 + m;
        maps.skyRange = top - lo[2] + 20;
        maps.skyMat = mul(ortho(-half, half, -half, half, 0, maps.skyRange), skyView);
        maps.skyTexel = 220 / (2 * half);
        const program = this.programs.depth;
        gl.useProgram(program.program);
        for (const [t, mat] of [[maps.shadow, maps.shadowMat], [maps.sky, maps.skyMat]]) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
            gl.viewport(0, 0, t.size, t.size);
            gl.clearColor(1, 1, 1, 1);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            gl.uniformMatrix4fv(program.u('uMVP'), false, mat);
            for (const g of casters) {
                gl.uniformMatrix4fv(program.u('uModel'), false, g.model ?? IDENTITY);
                gl.bindBuffer(gl.ARRAY_BUFFER, g.buffer);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
                gl.disableVertexAttribArray(1);
                gl.disableVertexAttribArray(2);
                gl.disableVertexAttribArray(3);
                if (!g.lines)
                    this.drawGroup(g);
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return maps;
    }
    /** WebGL2: multisampled scene target, resolved colour + depth textures and a half-resolution AO target. */
    ensureTargets(w, h) {
        const gl = this.gl;
        if (!this.gl2 || (this.targets && this.targets.w === w && this.targets.h === h))
            return this.targets;
        this.freeTargets();
        const samples = this.software ? 0 : Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0);
        const rb = (fmt, s) => { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); if (s)
            gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s, fmt, w, h);
        else
            gl.renderbufferStorage(gl.RENDERBUFFER, fmt, w, h); return r; };
        const tex = (internal, format, type, tw, th, filter) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, internal, tw, th, 0, format, type, null); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
            gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
        const t = { w, h, samples };
        if (samples) {
            t.msColor = rb(gl.RGBA8, samples);
            t.msDepth = rb(gl.DEPTH24_STENCIL8, samples);
            t.ms = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, t.ms);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.msColor);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, t.msDepth);
        }
        t.color = tex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h, gl.LINEAR);
        t.depth = tex(gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, w, h, gl.NEAREST);
        t.resolve = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.resolve);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.color, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, t.depth, 0);
        t.aw = Math.max(1, w >> 1);
        t.ah = Math.max(1, h >> 1);
        t.ao = tex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, t.aw, t.ah, gl.LINEAR);
        t.aoFb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.aoFb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.ao, 0);
        t.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.resolve);
        t.ok = t.ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (samples) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, t.ms);
            t.ok = t.ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return this.targets = t;
    }
    freeTargets() {
        const gl = this.gl, t = this.targets;
        if (!t)
            return;
        for (const r of [t.msColor, t.msDepth])
            if (r)
                gl.deleteRenderbuffer(r);
        for (const x of [t.color, t.depth, t.ao])
            gl.deleteTexture(x);
        for (const f of [t.ms, t.resolve, t.aoFb])
            if (f)
                gl.deleteFramebuffer(f);
        this.targets = null;
    }
    /** Interleave position/normal/linear colour per (object, material), so a CAD model is a few draw calls. */
    upload(meshes) {
        const gl = this.gl, groups = new Map();
        for (const m of meshes) {
            const mat = renderMaterial(m), key = (isPosed(m) ? `posed${groups.size}|` : '') + (m.lines ? 'lines|' : '') + `${m.id ?? ''}|${m.room ?? ''}|${mat.name}|${mat.metal}|${mat.rough}|${mat.proxy}|${mat.opacity}|${surfaceKey(mat.surface)}|${m.glow ?? ''}`;
            if (!groups.has(key))
                groups.set(key, { id: m.id, room: m.room, plane: m.plane, mat, glow: m.glow ?? NO_GLOW, meshes: [], posed: isPosed(m), lines: !!m.lines });
            groups.get(key).meshes.push(m);
        }
        return [...groups.values()].map(g => {
            if (g.posed)
                return this.uploadPosed(g);
            let count = 0;
            for (const m of g.meshes)
                count += m.positions.length / 3;
            const data = new Float32Array(count * FLOATS), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            let o = 0;
            for (const m of g.meshes) {
                const p = m.positions, n = m.normals, c = (m.color ?? [.65, .72, .7]).map(x => Math.pow(Math.max(0, x), 2.2));
                // `colors`: a colour a vertex (sRGB, three numbers each), the attribute that is already there; no new pass.
                // `uv`: where the material's images are read, two numbers a vertex.
                const vc = m.colors, uv = m.uv?.length === (p.length / 3) * 2 ? m.uv : null;
                for (let i = 0; i < p.length; i += 3, o += FLOATS) {
                    if (uv) {
                        data[o + 9] = uv[(i / 3) * 2]; data[o + 10] = uv[(i / 3) * 2 + 1];
                    }
                    data[o] = p[i]; data[o + 1] = p[i + 1]; data[o + 2] = p[i + 2];
                    data[o + 3] = n[i]; data[o + 4] = n[i + 1]; data[o + 5] = n[i + 2];
                    if (vc) {
                        data[o + 6] = LINEAR[Math.round(vc[i] * 255)]; data[o + 7] = LINEAR[Math.round(vc[i + 1] * 255)]; data[o + 8] = LINEAR[Math.round(vc[i + 2] * 255)];
                    }
                    else {
                        data[o + 6] = c[0]; data[o + 7] = c[1]; data[o + 8] = c[2];
                    }
                    for (let a = 0; a < 3; a++) {
                        if (p[i + a] < lo[a])
                            lo[a] = p[i + a];
                        if (p[i + a] > hi[a])
                            hi[a] = p[i + a];
                    }
                }
            }
            let buffer = null;
            if (gl) {
                buffer = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
                gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
            }
            return { ...g, buffer, count, bounds: { min: lo, max: hi } };
        });
    }
    /** A posed mesh's group: the local triangles' buffer is shared by every pose and kept, the pose is the group's `model`. */
    uploadPosed(g) {
        const m = g.meshes[0], gl = this.gl, c = (m.color ?? [.65, .72, .7]).map(x => Math.pow(Math.max(0, x), 2.2));
        // One buffer per (triangles, colour): the ghost shares a robot's triangles in another colour.
        const ck = c.join(), byColor = this.posedBuffers.get(m.local) ?? new Map();
        this.posedBuffers.set(m.local, byColor);
        let e = byColor.get(ck);
        if (!e) {
            const p = m.local.positions, n = m.local.normals, count = p.length / 3, data = new Float32Array(count * FLOATS), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            const uv = m.local.uv?.length === count * 2 ? m.local.uv : null;
            for (let i = 0, o = 0; i < p.length; i += 3, o += FLOATS) {
                if (uv) {
                    data[o + 9] = uv[(i / 3) * 2]; data[o + 10] = uv[(i / 3) * 2 + 1];
                }
                for (let a = 0; a < 3; a++) {
                    const v = p[i + a] * 1000;
                    data[o + a] = v;
                    data[o + 3 + a] = n[i + a];
                    data[o + 6 + a] = c[a];
                    if (v < lo[a])
                        lo[a] = v;
                    if (v > hi[a])
                        hi[a] = v;
                }
            }
            let buffer = null, indexBuffer = null;
            // A large placed model's triangles share their corners (`indices`): drawn by index, its vertices are a third
            // of its corners (an office's furniture is two million triangles).
            const idx = m.local.indices?.length && (this.gl2 || this.uintIndex) ? m.local.indices : null;
            if (gl) {
                buffer = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
                gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
                if (idx) {
                    indexBuffer = gl.createBuffer();
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
                    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx instanceof Uint32Array ? idx : Uint32Array.from(idx), gl.STATIC_DRAW);
                }
            }
            e = { buffer, indexBuffer, count: idx ? idx.length : count, box: { min: lo, max: hi } };
            byColor.set(ck, e);
            this.posedAll.add(e);
        }
        return { id: g.id, room: g.room, plane: g.plane, mat: g.mat, glow: g.glow, meshes: g.meshes, buffer: e.buffer, indexBuffer: e.indexBuffer, count: e.count, shared: true, model: m.model, bounds: posedBounds(e.box, m.model) };
    }
    /** The scene's item for a mesh: bounds, and the mesh itself with its triangles read only when something asks (a posed mesh's are not built per pose). */
    itemOf(m) {
        if (!isPosed(m))
            return { ...m, bounds: bounds(m) };
        const box = this.posedBuffers.get(m.local)?.values().next().value?.box ?? localBox(m.local);
        return Object.create(Object.getPrototypeOf(m), { ...Object.getOwnPropertyDescriptors(m), bounds: { value: posedBounds(box, m.model), enumerable: true } });
    }
    freeGroups(groups) { if (this.gl)
        for (const g of groups)
            if (!g.shared)
                this.gl.deleteBuffer(g.buffer); }
    /** Drops the shared buffers of posed meshes (a lost context, or this view's end). */
    freePosed() {
        if (this.gl && !this.gl.isContextLost())
            for (const e of this.posedAll) {
                if (e.buffer)
                    this.gl.deleteBuffer(e.buffer);
                if (e.indexBuffer)
                    this.gl.deleteBuffer(e.indexBuffer);
            }
        this.posedBuffers = new WeakMap();
        this.posedAll = new Set();
    }
    setMeshes(meshes, { fit = false, selected } = {}) {
        this.unsettled(SETTLE_MS);
        this.freeGroups(this.groups);
        this.items = meshes.map(m => this.itemOf(m));
        this.groups = this.upload(meshes);
        if (this.maps)
            this.maps.valid = false;
        this.selected = selected;
        if (this.studio || this.grid) {
            // The studio floor follows the units: a body that moved (an aircraft's root) keeps its floor and fade.
            this.footprint = footprint(this.items);
            this.freeGroups(this.roomGroups);
            this.room = this.floorMeshes();
            this.roomGroups = this.upload(this.room);
        }
        if (fit)
            this.fit(fit === true ? {} : fit);
        else
            this.draw();
    }
    /** Replace the posed overlay (tool markers at the timeline's moment) without re-uploading the placed models. */
    setOverlay(meshes = []) {
        this.unsettled(SETTLE_MS);
        this.freeGroups(this.overlayGroups);
        this.overlay = meshes;
        this.overlayItems = null;
        this.overlayGroups = this.upload(meshes);
        this.draw();
    }
    /**
     * The ghost: meshes of a pose that is not the scene's now (a policy's predicted action), drawn translucent over it
     * in `color` ([r, g, b, a], display values). It casts nothing, takes no picks and does not move the camera.
     */
    setGhost(meshes = [], color = GHOST) {
        this.freeGroups(this.ghostGroups);
        this.ghost = meshes;
        this.ghostColor = color;
        this.ghostGroups = this.upload(meshes);
        this.draw();
    }
    /**
     * Point lights at what glows from a run's records ([{ at: [x, y, z] mm, color: [r, g, b] 0..1 }], pose.js
     * glowLamps): they light the parts near them, the world's model too. At most four; none clears them. The CPU
     * renderer draws no lamps.
     */
    setLamps(lamps = []) {
        const pos = new Float32Array(12), col = new Float32Array(12);
        lamps.slice(0, 4).forEach((l, i) => { pos.set(l.at, i * 3); col.set(l.color, i * 3); });
        if (pos.every((v, i) => v === this.lampPos[i]) && col.every((v, i) => v === this.lampCol[i]))
            return;
        this.lampPos = pos;
        this.lampCol = col;
        this.draw();
    }
    /** Room shell around the units ({ min:[x,y], max:[x,y], height }), or null. It casts no shadows and takes no picks. */
    setRoom(room) {
        this.unsettled(SETTLE_MS);
        this.freeGroups(this.roomGroups);
        this.room = this.studio || this.grid ? this.floorMeshes() : room ? roomMeshes(room) : [];
        this.roomGroups = this.upload(this.room);
        this.draw();
    }
    /** The studio's or the grid's floor under the units' footprint. */
    floorMeshes() { const fp = this.footprint ?? { c: [0, 0], r: 1000 }; return studioMeshes(fp, this.tone?.floor, this.grid ? gridFade(fp)[3] : undefined); }
    /** The studio's colours ({ back, floor }, RGB 0..1; null: the light studio). Takes effect with the next setMeshes. */
    setTone(tone) { this.tone = tone ?? null; }
    setQuality(quality) { this.quality = quality === 'fast' ? 'fast' : 'realistic'; this.draw(); }
    setRoomVisible(show) { this.showRoom = !!show; this.draw(); }
    /**
     * Look at the units' bounds from the current direction. `fill` (0..1): stand where the bounds' corners fill that
     * share of the frame's narrower side (a picture); without it, a distance from the bounds' diagonal (any canvas).
     */
    fit({ fill } = {}) { if (!this.items.length)
        return; const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; for (const m of this.items)
        for (let a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], m.bounds.min[a]);
            max[a] = Math.max(max[a], m.bounds.max[a]);
        } this.state.target = min.map((v, i) => (v + max[i]) / 2); this.state.distance = Math.max(30, Math.hypot(...sub(max, min)) * 1.35);
        if (fill > 0) {
            // Fit the units' vertices, not their box: a box's corners stand far outside a long shape seen at an angle.
            // Then centre them: move the target by the middle of their extents on screen, and fit again.
            const { yaw, pitch } = this.state, back = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)], right = unit(cross([0, 0, 1], back)), up = cross(back, right);
            // A canvas not laid out yet has no size: take the window's shape.
            const cw = this.canvas.clientWidth || innerWidth, ch = this.canvas.clientHeight || innerHeight, ty = Math.tan(.75 / 2) * fill, tx = ty * cw / Math.max(1, ch);
            const points = [];
            for (const m of this.items) {
                const P = m.positions, step = 3 * Math.max(1, Math.floor(P.length / 3 / 20000));
                for (let i = 0; i + 2 < P.length; i += step)
                    points.push([P[i], P[i + 1], P[i + 2]]);
            }
            let target = this.state.target, d = 30;
            for (let pass = 0; pass < 3; pass++) {
                d = 30;
                for (const q of points) {
                    const v = sub(q, target), b = dot(v, back);
                    d = Math.max(d, b + Math.abs(dot(v, right)) / tx, b + Math.abs(dot(v, up)) / ty);
                }
                const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
                for (const q of points) {
                    const v = sub(q, target), z = d - dot(v, back), x = dot(v, right) / z, y = dot(v, up) / z;
                    lo[0] = Math.min(lo[0], x), hi[0] = Math.max(hi[0], x), lo[1] = Math.min(lo[1], y), hi[1] = Math.max(hi[1], y);
                }
                const mx = (lo[0] + hi[0]) / 2 * d, my = (lo[1] + hi[1]) / 2 * d;
                target = target.map((t, i) => t + right[i] * mx + up[i] * my);
            }
            this.state.target = target;
            this.state.distance = d;
        } this.draw(); this.onState(structuredClone(this.state)); }
    /**
     * A software rasterizer draws fast-path frames until the view has been still for `ms`, then refines once. Input
     * settles soon; a change of content (models arriving one by one as a world loads), a resize or a theme change
     * settles later, so a burst of them costs one realistic frame, not one each: a realistic frame takes seconds of
     * the page's thread there (CommandBufferProxyImpl::WaitForGetOffset in a trace, measured 2026-10-15).
     */
    unsettled(ms) {
        if (!this.still)
            this.settlesAt = Math.max(this.settlesAt ?? -1e9, performance.now() + ms);
    }
    /** Redraw on input (or, with `ms`, on another change). */
    requestDraw(ms = INPUT_SETTLE_MS) {
        this.unsettled(ms);
        if (this.pending)
            return;
        this.pending = requestAnimationFrame(() => { this.pending = 0; this.draw(); });
    }
    visibleRoom(eye) { return this.showRoom ? this.roomGroups.filter(g => roomPartVisible(g, eye)) : this.roomGroups.filter(g => g.room === 'floor' && roomPartVisible(g, eye)); }
    draw() {
        // What stands at a point of the scene (a unit's in-scene controls) follows each draw: the camera or the meshes moved.
        for (const fn of this.drawListeners ?? [])
            try {
                fn();
            }
            catch { /* a follower's own failure never stops the view */ }
        const gl = this.gl, c = this.canvas;
        if (this.pending) {
            cancelAnimationFrame(this.pending);
            this.pending = 0;
        }
        const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
        if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
        }
        const { distance, target } = this.state;
        this.eye = eyeOf(this.state);
        this.near = Math.max(.1, distance / 10000);
        this.proj = project(.75, w / h, Math.max(this.near, distance / 400), Math.max(100000, distance * 10));
        this.m = mul(this.proj, look(this.eye, target));
        if (!gl) {
            this.drawCPU(w, h);
            return;
        }
        if (this.lost || gl.isContextLost())
            return;
        const t0 = performance.now(), moving = this.software && t0 < (this.settlesAt ?? -1e9);
        clearTimeout(this.refine);
        if (moving && this.quality === 'realistic')
            this.refine = setTimeout(() => this.draw(), this.settlesAt - t0 + 20);
        const realistic = this.quality === 'realistic' && !!this.programs.real && !moving;
        // The view's cut, at this eye: the light maps are made again when it changes (what is cut casts nothing).
        this.cutNow = cutAt({ cut_mm: this.cutMm ?? undefined }, this.eye) ?? 0;
        if (this.maps && this.maps.cut !== this.cutNow)
            this.maps.valid = false;
        const targets = this.gl2 ? this.ensureTargets(w, h) : null, offscreen = targets?.ok;
        if (realistic) {
            this.ensureTextures();
            this.ensureMaps();
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, offscreen ? (targets.samples ? targets.ms : targets.resolve) : null);
        gl.viewport(0, 0, w, h);
        gl.clearColor(...(this.studio ? this.tone?.back ?? STUDIO_BACKGROUND : this.grid ? gridTheme().back : roomBackground()[realistic ? 'realistic' : 'fast']), 1);
        gl.clearStencil(0);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        const groups = [...this.visibleRoom(this.eye), ...this.groups, ...this.overlayGroups];
        if (realistic)
            this.drawRealistic(groups);
        else
            this.drawFast(groups);
        this.drawGhost();
        this.drawOutline();
        if (offscreen) {
            // No screen-space AO on the studio: its depth-derived normals band across a floor seen at a grazing angle.
            const ssao = realistic && !!this.programs.ssao && !this.studio && !this.grid, post = ssao || (!targets.samples && this.programs.compose);
            if (targets.samples) {
                // Resolve MSAA into the RGBA8 textures, never straight to the canvas: a multisample resolve needs the
                // same format on both sides, and the canvas (alpha: false) is RGB on some GPUs (NVIDIA), where a
                // direct resolve fails with INVALID_OPERATION and nothing is drawn.
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.ms);
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.resolve);
                gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | (post ? gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT : 0), gl.NEAREST);
            }
            if (post)
                this.drawPost(targets, w, h, ssao, realistic);
            else {
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.resolve);
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
                gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        this.frameMs = performance.now() - t0;
        c.dataset.renderer = `${this.gl2 ? 'webgl2' : 'webgl1'} ${realistic ? 'realistic' : 'fast'}${offscreen ? (targets.samples ? ` msaa${targets.samples}` : ' fxaa') : ''}${this.software ? ' software' : ''}`;
    }
    bindGroup(g, withNormal = true, withColor = true, u = null) {
        const gl = this.gl;
        if (u)
            gl.uniformMatrix4fv(u('uModel'), false, g.model ?? IDENTITY);
        gl.bindBuffer(gl.ARRAY_BUFFER, g.buffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
        if (withNormal) {
            gl.enableVertexAttribArray(1);
            gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRIDE, 12);
        }
        else
            gl.disableVertexAttribArray(1);
        if (withColor) {
            gl.enableVertexAttribArray(2);
            gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE, 24);
            gl.enableVertexAttribArray(3);
            gl.vertexAttribPointer(3, 2, gl.FLOAT, false, STRIDE, 36);
        }
        else {
            gl.disableVertexAttribArray(2);
            gl.disableVertexAttribArray(3);
        }
    }
    /** Draws a bound group: by index when its triangles share corners (a placed model's), else as they come. */
    drawGroup(g) {
        const gl = this.gl;
        if (g.indexBuffer) {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.indexBuffer);
            gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, 0);
        }
        else
            gl.drawArrays(g.lines ? gl.LINES : gl.TRIANGLES, 0, g.count);
    }
    /** The studio and grid floors fade out from about the units' footprint (uFade); nothing else fades. The grid floor is ruled (uGrid). */
    fadeFor(u, g) {
        const gl = this.gl, floor = (this.studio || this.grid) && g.room === 'floor', fp = this.footprint ?? { c: [0, 0], r: 1000 };
        // The grid reaches further than the studio's sweep before it fades: a floor to stand a scene on, out to the horizon.
        gl.uniform4fv(u('uFade'), floor ? this.grid ? gridFade(fp) : studioFade(fp) : [0, 0, 0, 0]);
        gl.uniform3fv(u('uBack'), this.grid ? gridTheme().back : this.tone?.back ?? STUDIO_BACKGROUND);
        const [cell, section] = gridSpacing(fp);
        gl.uniform4fv(u('uGrid'), this.grid && g.room === 'floor' ? [cell, section, .45, 1] : [0, 0, 0, 0]);
        gl.uniform3fv(u('uCellCol'), gridTheme().cell);
        gl.uniform3fv(u('uSectCol'), gridTheme().section);
    }
    /** The ghost, after the scene: blended over it, tested against its depth and writing none (so it hides nothing). */
    drawGhost() {
        if (!this.ghostGroups.length)
            return;
        const gl = this.gl, p = this.programs.ghost;
        gl.useProgram(p.program);
        gl.uniformMatrix4fv(p.u('uMVP'), false, this.m);
        gl.uniform3fv(p.u('uEye'), this.eye);
        gl.uniform4fv(p.u('uGhost'), this.ghostColor ?? GHOST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        for (const g of this.ghostGroups) {
            this.bindGroup(g, true, true, p.u);
            this.drawGroup(g);
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
    }
    /** Whether a mesh is outlined: the selected one, or what force dragging would grab under the pointer (a prefix of ids: one robot link has several meshes). */
    isHot(id) { return !!id && (id === this.selected || (!!this.hover && id.startsWith(this.hover))); }
    /** Outlines the meshes whose id starts with `prefix` (null: none), without uploading anything. */
    setHover(prefix) { if ((prefix ?? null) === (this.hover ?? null))
        return; this.hover = prefix ?? null; this.requestDraw(); }
    /** Selected groups write stencil 1, so the outline pass can draw a silhouette ring around them. */
    stencilFor(g) { const gl = this.gl, sel = this.isHot(g.id); if (sel) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    }
    else
        gl.disable(gl.STENCIL_TEST); return sel; }
    /** The reader of a material's images by their refs (a body's photographed maps): ref → an image (ImageBitmap …), or null. */
    setImageReader(read) {
        this.readImage = typeof read === 'function' ? read : null;
    }
    /** Cut away what is above `mm` while the eye is above it (a view's `cut_mm`: an interior seen from above); null: none. */
    setCut(mm) {
        this.cutMm = Number.isFinite(mm) && mm > 0 ? mm : null;
        this.requestDraw();
    }
    /** A 1×1 white texture: what an image a material has not got (or not yet read) is drawn as. */
    whiteTexture() {
        const gl = this.gl;
        if (!this.white) {
            this.white = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, this.white);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
        }
        return this.white;
    }
    /**
     * The texture of one image of a material: an image the page has (ImageBitmap, an image element, a canvas, or
     * `{ data, width, height }` RGBA bytes), or a ref that `readImage` decodes. Null until it is there, or when it is not.
     * Repeated, mipmapped, filtered anisotropically; WebGL1 takes it at a power of two.
     */
    surfaceTexture(src) {
        if (this.surfaceTextures.has(src))
            return this.surfaceTextures.get(src);
        this.surfaceTextures.set(src, null);
        const make = image => {
            const gl = this.gl;
            if (!gl || this.lost || gl.isContextLost() || !this.surfaceTextures.has(src))
                return;
            const raw = image && typeof image === 'object' && 'data' in image && !('getContext' in image) && !(typeof ImageData !== 'undefined' && image instanceof ImageData), w = image.width, h = image.height;
            if (!(w > 0 && h > 0))
                return;
            const pot = n => (n & (n - 1)) === 0;
            let source = image;
            if (!this.gl2 && (!pot(w) || !pot(h)) && typeof document !== 'undefined') {
                // WebGL1 repeats and mipmaps only a power-of-two texture.
                const c = document.createElement('canvas');
                c.width = 2 ** Math.round(Math.log2(w));
                c.height = 2 ** Math.round(Math.log2(h));
                if (raw) {
                    const t = document.createElement('canvas');
                    t.width = w;
                    t.height = h;
                    t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.byteLength), w, h), 0, 0);
                    c.getContext('2d').drawImage(t, 0, 0, c.width, c.height);
                }
                else
                    c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
                source = c;
            }
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
            if (raw && source === image)
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, image.data instanceof Uint8Array ? image.data : new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength));
            else
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            if (this.aniso)
                gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
            this.surfaceTextures.set(src, tex);
            this.requestDraw();
        };
        if (typeof src === 'string') {
            if (this.readImage)
                void Promise.resolve(this.readImage(src)).then(img => { if (img)
                    make(img); }, () => { });
        }
        else if (src)
            make(src);
        return this.surfaceTextures.get(src) ?? null;
    }
    /**
     * Binds a group's material images to their units and says which it has (uHas, uHasAo), its cut-out and its
     * opacity; → whether any image is drawn (the realistic path then draws no procedural relief over the photograph).
     */
    bindSurface(u, mat) {
        const gl = this.gl, s = mat.surface, white = this.whiteTexture(), units = this.surfaceUnits ??= gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
        const tex = {};
        for (const [k, unit] of Object.entries(SURFACE_UNITS)) {
            tex[k] = s?.[k] && unit < units ? this.surfaceTexture(s[k]) : null;
            if (unit < units) {
                gl.activeTexture(gl.TEXTURE0 + unit);
                gl.bindTexture(gl.TEXTURE_2D, tex[k] ?? white);
            }
        }
        gl.uniform4f(u('uHas'), tex.color ? 1 : 0, tex.normal ? 1 : 0, tex.roughness ? 1 : 0, tex.metalness ? 1 : 0);
        gl.uniform1f(u('uHasAo'), tex.ao ? 1 : 0);
        // A cut-out image (a leaf, a grille) that has not been read yet is not drawn as its whole card.
        gl.uniform1f(u('uAlphaCut'), s?.alphaCut > 0 ? s.alphaCut : 0);
        gl.uniform1f(u('uOpacity'), mat.opacity ?? 1);
        return !!(tex.color || tex.normal || tex.roughness || tex.metalness || tex.ao);
    }
    /** The samplers of the material images, each at its unit (a program that has none of them ignores this). */
    surfaceSamplers(u) {
        const gl = this.gl, units = this.surfaceUnits ??= gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
        for (const [name, unit] of [['uMapCol', SURFACE_UNITS.color], ['uMapNrm', SURFACE_UNITS.normal], ['uMapRough', SURFACE_UNITS.roughness], ['uMapMetal', SURFACE_UNITS.metalness], ['uMapAo', SURFACE_UNITS.ao]])
            gl.uniform1i(u(name), unit < units ? unit : SURFACE_UNITS.color);
        gl.uniform1f(u('uCut'), this.cutNow ?? 0);
    }
    /** Opaque groups first; then the see-through ones (glass), blended over them and writing no depth. */
    inOrder(groups) {
        const clear = groups.filter(g => (g.mat?.opacity ?? 1) < 1);
        return clear.length ? [...groups.filter(g => (g.mat?.opacity ?? 1) >= 1), ...clear] : groups;
    }
    /** Turns blending on at the first see-through group of an ordered list. */
    blendFor(g) {
        const gl = this.gl, clear = (g.mat?.opacity ?? 1) < 1;
        if (clear && !this.blending) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.depthMask(false);
            this.blending = true;
        }
    }
    endBlend() {
        if (!this.blending)
            return;
        const gl = this.gl;
        gl.disable(gl.BLEND);
        gl.depthMask(true);
        this.blending = false;
    }
    drawFast(groups) {
        const gl = this.gl, p = this.programs.fast;
        gl.useProgram(p.program);
        gl.uniformMatrix4fv(p.u('uMVP'), false, this.m);
        gl.uniform3fv(p.u('uLampPos'), this.lampPos);
        gl.uniform3fv(p.u('uLampCol'), this.lampCol);
        this.surfaceSamplers(p.u);
        for (const g of this.inOrder(groups)) {
            this.blendFor(g);
            gl.uniform1f(p.u('uSel'), this.stencilFor(g) ? 1 : 0);
            gl.uniform1f(p.u('uEmit'), g.mat.emit);
            gl.uniform3fv(p.u('uGlow'), g.glow ?? NO_GLOW);
            this.bindSurface(p.u, g.mat);
            this.fadeFor(p.u, g);
            this.bindGroup(g, true, true, p.u);
            this.drawGroup(g);
        }
        this.endBlend();
        gl.disable(gl.STENCIL_TEST);
        gl.activeTexture(gl.TEXTURE0);
    }
    drawRealistic(groups) {
        const gl = this.gl, p = this.programs.real, u = p.u, tx = this.textures, maps = this.maps;
        gl.useProgram(p.program);
        gl.uniformMatrix4fv(u('uMVP'), false, this.m);
        gl.uniform3fv(u('uEye'), this.eye);
        const units = [['uBumpTex', null], ['uVaryTex', tx.vary], ['uEnv', tx.env], ['uShadow', maps.shadow.tex], ['uSky', maps.sky.tex]];
        units.forEach(([name, tex], i) => { gl.uniform1i(u(name), i); if (tex) {
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, tex);
        } });
        gl.uniformMatrix4fv(u('uShadowMat'), false, maps.shadowMat);
        gl.uniform1f(u('uShadowTexel'), maps.shadowTexel);
        gl.uniform1f(u('uShadowUV'), 1 / maps.shadow.size);
        gl.uniform1f(u('uShadowBias'), maps.shadowBias);
        gl.uniformMatrix4fv(u('uSkyMat'), false, maps.skyMat);
        gl.uniform1f(u('uSkyRange'), maps.skyRange);
        gl.uniform1f(u('uSkyTexel'), maps.skyTexel);
        gl.uniform3fv(u('uKeyDir'), LIGHTS.key);
        gl.uniform3fv(u('uKeyCol'), LIGHTS.keyColor);
        gl.uniform3fv(u('uFillDir'), LIGHTS.fills.flatMap(f => f.dir));
        gl.uniform3fv(u('uFillCol'), LIGHTS.fills.flatMap(f => f.color));
        gl.uniform1f(u('uExposure'), LIGHTS.exposure);
        gl.uniform1f(u('uAmbient'), LIGHTS.ambient);
        gl.uniform3fv(u('uLampPos'), this.lampPos);
        gl.uniform3fv(u('uLampCol'), this.lampCol);
        this.surfaceSamplers(u);
        let bump = null;
        for (const g of this.inOrder(groups)) {
            const m = g.mat;
            this.blendFor(g);
            // A photographed surface carries its own relief and variation: no procedural one over it.
            const photo = this.bindSurface(u, m);
            if (bump !== m.tex) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, tx[m.tex] ?? tx.none);
                bump = m.tex;
            }
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1f(u('uTile'), m.tile);
            gl.uniform1f(u('uVaryTile'), m.varyTile ?? m.tile * 5);
            // A product shot (studio) shows a part's form, not its print texture: a third of the bump.
            gl.uniform1f(u('uBump'), photo ? 0 : m.bump * (this.studio ? .3 : 1));
            gl.uniform4f(u('uVary'), photo ? 0 : m.mottle, photo ? 0 : m.speck, photo ? 0 : m.rvar, 0);
            gl.uniform1f(u('uBrush'), m.tex === 'brush' ? m.rvar : 0);
            gl.uniform1f(u('uMetal'), m.metal);
            gl.uniform1f(u('uRough'), m.rough);
            gl.uniform1f(u('uEmit'), m.emit);
            gl.uniform3fv(u('uGlow'), g.glow ?? NO_GLOW);
            this.fadeFor(u, g);
            gl.uniform1f(u('uProxy'), m.proxy ? 1 : 0);
            // Far room surfaces can be outside the fitted light maps' useful range; they still receive.
            gl.uniform1f(u('uMaps'), 1);
            gl.uniform1f(u('uSel'), this.stencilFor(g) ? 1 : 0);
            this.bindGroup(g, true, true, u);
            this.drawGroup(g);
        }
        this.endBlend();
        gl.disable(gl.STENCIL_TEST);
        gl.activeTexture(gl.TEXTURE0);
    }
    drawOutline() {
        const gl = this.gl, sel = this.groups.filter(g => this.isHot(g.id));
        if (!sel.length)
            return;
        const p = this.programs.outline, dpr = Math.min(devicePixelRatio || 1, 2);
        gl.useProgram(p.program);
        gl.uniformMatrix4fv(p.u('uMVP'), false, this.m);
        gl.uniform2f(p.u('uPx'), 2.2 * dpr * 2 / this.canvas.width, 2.2 * dpr * 2 / this.canvas.height);
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.NOTEQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        gl.depthMask(false);
        gl.disable(gl.DEPTH_TEST);
        for (const g of sel) {
            this.bindGroup(g, true, false, p.u);
            if (!g.lines)
                this.drawGroup(g);
        }
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        gl.disable(gl.STENCIL_TEST);
    }
    drawPost(t, w, h, ssaoOn, realistic) {
        const gl = this.gl, ssao = this.programs.ssao, compose = this.programs.compose;
        gl.disable(gl.DEPTH_TEST);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.disableVertexAttribArray(1);
        gl.disableVertexAttribArray(2);
        gl.activeTexture(gl.TEXTURE0);
        if (ssaoOn) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, t.aoFb);
            gl.viewport(0, 0, t.aw, t.ah);
            gl.useProgram(ssao.program);
            gl.bindTexture(gl.TEXTURE_2D, t.depth);
            gl.uniform1i(ssao.u('uDepth'), 0);
            gl.uniformMatrix4fv(ssao.u('uProj'), false, this.proj);
            gl.uniformMatrix4fv(ssao.u('uInvProj'), false, invert(this.proj));
            gl.uniform2f(ssao.u('uTexel'), 1 / w, 1 / h);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        gl.useProgram(compose.program);
        gl.bindTexture(gl.TEXTURE_2D, t.color);
        gl.uniform1i(compose.u('uColor'), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, t.ao);
        gl.uniform1i(compose.u('uAO'), 1);
        gl.uniform2f(compose.u('uAOTexel'), 1 / t.aw, 1 / t.ah);
        gl.uniform1f(compose.u('uAOOn'), ssaoOn ? 1 : 0);
        gl.uniform2f(compose.u('uPx'), 1 / w, 1 / h);
        gl.uniform1f(compose.u('uFXAA'), t.samples ? 0 : 1);
        gl.uniform1f(compose.u('uVignette'), realistic ? .22 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.DEPTH_TEST);
    }
    /**
     * Force dragging: `handler` is { grab(hit) → boolean, move(target), release() } in scene millimetres, or null to end
     * the mode. `grab` may refuse a hit (a fixed body). The scene does not change: the caller owns the force.
     */
    setDrag(handler) { if (this.dragging && !handler) {
        this.dragging = null;
        this.drag?.release();
    } this.drag = handler || null; if (!handler)
        this.setHover(null); this.canvas.dataset.drag = handler ? 'on' : 'off'; }
    /**
     * Handles: overlay marks a press moves, in any mode (a camera's mark, scene-cameras.js). `handler` is
     * { takes(id) → boolean, grab(hit, event) → boolean, move(event), release(event, cancelled) }, or null. `move` reads
     * the pointer with `rayPlane` itself: a handle chooses its own plane. The scene does not change: the caller moves it.
     */
    setHandles(handler) { if (this.handling && !handler) {
        this.handling = null;
        this.handles?.release(null, true);
    } this.handles = handler || null; this.overlayItems = null; this.canvas.style.cursor = ''; this.canvas.dataset.handles = handler ? 'on' : 'off'; }
    /** The overlay marks the handles take, with their bounds (read when a press asks, not at each overlay). */
    handleItems() { return this.handles ? (this.overlayItems ??= (this.overlay ?? []).filter(m => m.id && this.handles.takes(m.id)).map(m => ({ ...m, bounds: bounds(m) }))) : []; }
    /**
     * The handle under a pointer event: { id, point, distance }, or null. A camera's handle is lines one pixel wide (a
     * frustum's edges), so a press within `px` CSS pixels of one of its edges on screen takes it; its `point` is then
     * the nearest end of that edge.
     */
    handleAt(e, px = 8) {
        const items = this.handleItems(), hit = this.raycast(e, items.filter(m => !m.lines));
        if (hit || !items.length)
            return hit;
        const rect = this.canvas.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
        let best = null;
        for (const m of items) {
            // A line mark's edges are its segments (a pair of points each); a mesh's are its triangles' sides.
            const p = m.positions, step = m.lines ? 6 : 9, corners = m.lines ? [0, 3] : [0, 3, 6];
            for (let k = 0; k + step - 1 < p.length; k += step) {
                const v = corners.map(o => [p[k + o], p[k + o + 1], p[k + o + 2]]), s = v.map(q => this.project(q));
                for (let i = 0; i < (m.lines ? 1 : 3); i++) {
                    const a = s[i], b = s[(i + 1) % v.length];
                    if (!a || !b)
                        continue;
                    const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
                    if (d <= px && (!best || d < best.d))
                        best = { d, id: m.id, point: t < .5 ? v[i] : v[(i + 1) % v.length] };
                }
            }
        }
        return best ? { id: best.id, point: best.point, distance: Math.hypot(...sub(best.point, eyeOf(this.state))) } : null;
    }
    /** Where the view's eye is (mm). */
    eyePoint() { return eyeOf(this.state); }
    /** The camera ray under a pointer event: { origin, dir } in millimetres. */
    /**
     * Where a world point (mm) is on the canvas: { x, y } in CSS pixels from its top-left corner, the inverse of `ray`;
     * null behind the eye. A view's in-scene controls stand there (unit-affordance.js).
     */
    project(point) { const eye = eyeOf(this.state), forward = unit(sub(this.state.target, eye)), right = unit(cross(forward, [0, 0, 1])), up = cross(right, forward), v = sub(point, eye), z = dot(v, forward); if (z <= 1e-6)
        return null; const w = this.canvas.clientWidth || 1, hh = this.canvas.clientHeight || 1, f = Math.tan(.75 / 2), nx = dot(v, right) / (z * f * w / hh), ny = dot(v, up) / (z * f); return { x: (nx + 1) / 2 * w, y: (1 - ny) / 2 * hh }; }
    /** Calls `fn` at each draw; returns what stops it. */
    onDraw(fn) { (this.drawListeners ??= new Set()).add(fn); return () => this.drawListeners.delete(fn); }
    /** The bounds (mm) of every drawn mesh with this id, or whose id passes this test ({ min, max }), or null: where a unit stands in the view now. */
    boundsOf(id) { const is = typeof id === 'function' ? id : x => x === id; let lo = null, hi = null; for (const m of this.items ?? [])
        if (is(m.id)) {
            lo = lo ? lo.map((v, i) => Math.min(v, m.bounds.min[i])) : [...m.bounds.min];
            hi = hi ? hi.map((v, i) => Math.max(v, m.bounds.max[i])) : [...m.bounds.max];
        } return lo ? { min: lo, max: hi } : null; }
    ray(e) { const eye = eyeOf(this.state), rect = this.canvas.getBoundingClientRect(), ndc = [(e.clientX - rect.left) / rect.width * 2 - 1, 1 - (e.clientY - rect.top) / rect.height * 2], forward = unit(sub(this.state.target, eye)), right = unit(cross(forward, [0, 0, 1])), up = cross(right, forward), f = Math.tan(.75 / 2); return { origin: eye, dir: unit(forward.map((v, i) => v + right[i] * ndc[0] * f * rect.width / rect.height + up[i] * ndc[1] * f)) }; }
    /** Where the pointer's ray meets the plane through `point` with `normal`, or null. */
    rayPlane(e, point, normal) { const { origin, dir } = this.ray(e), d = dot(dir, normal); if (Math.abs(d) < 1e-6)
        return null; const t = dot(sub(point, origin), normal) / d; return t > 0 ? origin.map((v, i) => v + dir[i] * t) : null; }
    /** Nearest identified triangle under a pointer event among `items` (the scene's): { id, point, distance } (mm), or null. Bounding boxes, then Moller-Trumbore; an item with no triangles, its box. */
    raycast(e, items = this.items) {
        const { origin, dir } = this.ray(e);
        let best = null;
        for (const obj of items) {
            if (!obj.id)
                continue;
            let lo = 0, hi = Infinity;
            for (let i = 0; i < 3; i++) {
                if (Math.abs(dir[i]) < 1e-9) {
                    if (origin[i] < obj.bounds.min[i] || origin[i] > obj.bounds.max[i])
                        hi = -1;
                    continue;
                }
                const a = (obj.bounds.min[i] - origin[i]) / dir[i], b = (obj.bounds.max[i] - origin[i]) / dir[i];
                lo = Math.max(lo, Math.min(a, b));
                hi = Math.min(hi, Math.max(a, b));
            }
            if (hi < lo || (best && lo > best.distance))
                continue;
            const p = obj.positions;
            // An item with no triangles yet (a unit's box while its model loads) is hit on its box.
            if (!p) {
                best = { id: obj.id, distance: lo, point: origin.map((o, i) => o + dir[i] * lo) };
                continue;
            }
            for (let k = 0; k + 8 < p.length; k += 9) {
                const e1 = [p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]], e2 = [p[k + 6] - p[k], p[k + 7] - p[k + 1], p[k + 8] - p[k + 2]], pv = cross(dir, e2), det = dot(e1, pv);
                if (Math.abs(det) < 1e-12)
                    continue;
                const tv = [origin[0] - p[k], origin[1] - p[k + 1], origin[2] - p[k + 2]], u = dot(tv, pv) / det;
                if (u < 0 || u > 1)
                    continue;
                const qv = cross(tv, e1), v = dot(dir, qv) / det;
                if (v < 0 || u + v > 1)
                    continue;
                const t = dot(e2, qv) / det;
                if (t > 0 && (!best || t < best.distance))
                    best = { id: obj.id, distance: t, point: origin.map((o, i) => o + dir[i] * t) };
            }
        }
        return best;
    }
    /** A press that picks (a tap): what `pressAt` resolves it to, the one picker of the view. */
    pick(e) { const hit = this.pressAt(e); if (hit)
        this.onPick(hit.id); }
    /**
     * Touch: a press reaches FINGER_PX round it (a mouse's, PICK_PX), and the drag handler's pins come before the bodies.
     * The canvas then takes no page scroll or browser zoom under a finger.
     */
    setTouch(on) { this.touch = !!on; this.canvas.style.touchAction = on ? 'none' : ''; this.canvas.dataset.touch = on ? 'on' : 'off'; }
    /**
     * What a press means, resolved as every simulation surface resolves it (world/sim-touch.js resolvePress): the pins
     * offered (`pins`: [{ id, point (mm), … }], a rod's end) within reach first, then the nearest body hit by the ray at the
     * press or, missing it, at the points of two rings round it (pressRing). → { id, point, distance, pin? } or null.
     * `reach`: FINGER_PX under a finger or in Touch, else PICK_PX.
     */
    pressAt(e, { pins = [], reach = this.touch || e.pointerType === 'touch' ? FINGER_PX : PICK_PX } = {}) {
        const rect = this.canvas.getBoundingClientRect(), at = [e.clientX, e.clientY], eye = eyeOf(this.state), candidates = [];
        for (const pin of pins) {
            const s = pin.point && this.project(pin.point);
            if (s)
                candidates.push({ kind: 'pin', id: pin.id, screen: [rect.left + s.x, rect.top + s.y], depth: Math.hypot(...sub(pin.point, eye)), point: pin.point, pin });
        }
        for (const [dx, dy] of pressRing(reach)) {
            const hit = this.raycast({ clientX: at[0] + dx, clientY: at[1] + dy });
            if (hit) {
                candidates.push({ kind: 'part', id: hit.id, screen: [at[0] + dx, at[1] + dy], depth: hit.distance, point: hit.point });
                break;
            }
        }
        const best = resolvePress(at, candidates, reach);
        return best ? { id: best.id, point: best.point, distance: best.depth, ...(best.pin ? { pin: best.pin } : {}) } : null;
    }
    drawCPU(width, height) {
        const ctx = this.cpu;
        ctx.fillStyle = this.grid ? '#0d1116' : this.studio ? (this.tone ? `rgb(${this.tone.back.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(' ')})` : '#d6d9db') : roomBackground().cpu;
        ctx.fillRect(0, 0, width, height);
        const triangles = [], shell = [], details = [];
        const light = unit([-.4, -.6, 1]);
        const room = this.room.filter(m => (this.showRoom || m.room === 'floor') && roomPartVisible(m, this.eye));
        for (const item of [...room, ...this.items, ...this.overlay]) {
            const into = item.surface ? shell : item.room ? details : triangles;
            const p = item.positions, n = item.normals, color = shade(item, this.selected), glow = item.glow ?? NO_GLOW;
            if (item.lines) {
                // A line mark is a pair of points per segment, stroked one pixel wide.
                const m = this.m, at = (x, y, z) => { const w = m[3] * x + m[7] * y + m[11] * z + m[15]; return w > 0 ? { w, xy: [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w * width / 2 + width / 2, height / 2 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * height / 2] } : null; };
                for (let i = 0; i + 5 < p.length; i += 6) {
                    const a = at(p[i], p[i + 1], p[i + 2]), b = at(p[i + 3], p[i + 4], p[i + 5]);
                    if (a && b)
                        details.push({ line: [a.xy, b.xy], depth: (a.w + b.w) / 2, color: 'rgb(' + color.map((c, k) => Math.round(Math.min(1, c + glow[k]) * 255)).join(',') + ')' });
                }
                continue;
            }
            for (let i = 0; i < p.length; i += 9) {
                const v = [];
                let depth = 0, valid = true;
                for (let j = 0; j < 9; j += 3) {
                    const x = p[i + j], y = p[i + j + 1], z = p[i + j + 2], m = this.m;
                    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
                    if (w <= 0) {
                        valid = false;
                        break;
                    }
                    v.push([(m[0] * x + m[4] * y + m[8] * z + m[12]) / w * width / 2 + width / 2, height / 2 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * height / 2]);
                    depth += w;
                }
                if (!valid)
                    continue;
                const brightness = .42 + .58 * Math.abs(n[i] * light[0] + n[i + 1] * light[1] + n[i + 2] * light[2]);
                into.push({ v, depth, color: 'rgb(' + color.map((c, k) => Math.round(Math.min(1, c * brightness + glow[k]) * 255)).join(',') + ')' });
            }
        }
        // Paint the room shell first: it encloses everything, and its huge quads would break per-triangle depth sorting.
        const back = (a, b) => b.depth - a.depth;
        for (const t of [...shell.sort(back), ...details.sort(back), ...triangles.sort(back)]) {
            if (t.line) {
                ctx.beginPath();
                ctx.moveTo(...t.line[0]);
                ctx.lineTo(...t.line[1]);
                ctx.strokeStyle = t.color;
                ctx.lineWidth = 1;
                ctx.stroke();
                continue;
            }
            ctx.beginPath();
            ctx.moveTo(...t.v[0]);
            ctx.lineTo(...t.v[1]);
            ctx.lineTo(...t.v[2]);
            ctx.closePath();
            ctx.fillStyle = t.color;
            ctx.fill();
        }
        if (!this.caption)
            return;
        ctx.fillStyle = '#6e8992';
        ctx.font = `${10 * (devicePixelRatio || 1)}px system-ui`;
        ctx.fillText(l10n('workbench.ui.cpu-renderer-geometry-preview', 'CPU renderer · geometry preview'), 16, 44);
    }
    dispose() {
        this.resize.disconnect();
        this.theme.disconnect();
        if (this.pending)
            cancelAnimationFrame(this.pending);
        for (const fn of this.listeners)
            fn();
        clearTimeout(this.refine);
        const gl = this.gl;
        if (gl && !gl.isContextLost()) {
            this.freeGroups(this.groups);
            this.freeGroups(this.overlayGroups);
            this.freeGroups(this.ghostGroups);
            this.freeGroups(this.roomGroups);
            this.freePosed();
            this.freeTargets();
            for (const t of Object.values(this.textures ?? {}))
                gl.deleteTexture(t);
            for (const t of this.surfaceTextures.values())
                if (t)
                    gl.deleteTexture(t);
            if (this.white)
                gl.deleteTexture(this.white);
            for (const t of [this.maps?.shadow, this.maps?.sky].filter(Boolean)) {
                gl.deleteTexture(t.tex);
                gl.deleteRenderbuffer(t.depth);
                gl.deleteFramebuffer(t.fb);
            }
            for (const p of Object.values(this.programs ?? {}))
                if (p)
                    gl.deleteProgram(p.program);
            gl.deleteBuffer(this.quadBuffer);
            // Each pane render re-creates views; release the context now, before the browser cap.
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
        this.groups = this.roomGroups = this.overlayGroups = [];
        // What it drew goes with it: a view something still holds (a closure of a build that goes on) keeps no meshes.
        this.items = this.overlay = this.room = [];
        this.overlayItems = null;
    }
}
/** Overhead lighting: a shadowed key from the nearest ceiling troffer, two unshadowed troffer fills, a rim and floor bounce. */
const LIGHTS = {
    // Irradiance units (divided by pi in the BRDF). The environment already holds each troffer, so scale its diffuse
    // share down to keep the key's shadow legible. Specular reflections of the panels keep full strength.

    key: unit([-.55, -.5, 1]), keyColor: [7.6, 7.3, 6.9], exposure: .65, ambient: .46,
    fills: [{ dir: unit([-.7, .25, 1]), color: [1.55, 1.56, 1.54] }, { dir: unit([.6, .7, .9]), color: [1.05, 1.08, 1.12] }, { dir: unit([-.25, .95, .3]), color: [.95, 1.0, 1.06] }, { dir: [0, 0, -1], color: [.78, .75, .72] }],
};
function invert(m) { const inv = Array(16), [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
    inv[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d; inv[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d; inv[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d; inv[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
    inv[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d; inv[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d; inv[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d; inv[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
    inv[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d; inv[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d; inv[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d; inv[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
    inv[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d; inv[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d; inv[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d; inv[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
    return inv; }

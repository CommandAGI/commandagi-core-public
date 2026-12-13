/**
 * A PHOTO TO AN ARTICULATED 3D DOCUMENT (docs/engineering.md § a photo to jointed parts). Image to 3D (fal) gives a
 * mesh with no joints. This pass gives it parts and joints, as SDK code:
 *
 *   1. image to 3D        the photo through fal (`fal-ai/trellis`, docs/providers/fal.md): one GLB, kept beside the file
 *   2. a model agent      a vision model with tools (OpenRouter) sees the photo, three depth views of the mesh and
 *                         its measures, and proposes the parts as boxes fitted to the mesh, each joint (revolute or
 *                         prismatic, anchor, axis, limits) and what a joint `requires` of another (a drawer that moves
 *                         only with its door open). Free text and pictures go to the model; no code here reads them.
 *   3. a sweep per joint  each proposed joint is a `<check kind="interference" sweep={{ joints: [id] }}>` built and
 *                         measured by the local 3D design service (`commandagi check`, docs/formats.md § design
 *                         checks). A joint whose sweep collides, or that cannot be swept within its limits (a
 *                         `requires` outside the other joint's limits, say), is REFUSED with the check's reason. The
 *                         model sees each verdict and may revise. The file written holds only the joints whose sweeps
 *                         pass, with their checks; a refused joint is never written as a joint (its reason is a comment).
 *   4. the mesh per part  each triangle of the mesh goes to the part whose box holds it with the joints at the values
 *                         the photo shows (`seen`: a door open in the photo is open in the mesh), and is moved back with
 *                         its part to the pose the file draws (every joint at 0). Each part's triangles are a
 *                         `<meshBody>` fixed on its box (`<joint kind="fixed">`), so the mesh moves with the joints; the
 *                         box stays as the hidden kinematic and collision stand-in the kernel sweeps (a mesh body has
 *                         no solid), and each sweep names only the boxes.
 *   5. the fit            how well the boxes hold the mesh: the share of each box's largest face its part's mesh
 *                         fills, and the share of the mesh's area outside every box. A box the mesh does not fill, or
 *                         a mesh outside the boxes, is said (`fit.flags`), beside the sweeps; it refuses nothing.
 *   6. the fit search     a deterministic search (not a model) of each joint's hinge place, axis and `seen`, within
 *                         bounds of the model's guess, for the pose that holds the most of the mesh; a searched joint is
 *                         kept only when it raises the fit and its sweep still passes. The header says what it changed,
 *                         with the fit before and after; where it reaches no threshold, the flags stay.
 *
 * Every provider answer is kept in `record` (the fal answer, each chat completion), so a test replays a run exactly.
 */
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { parseGLB } from '../../domain/world/geometry.js';
import { ROUTES } from '../../domain/world/system-one.js';
import { memoryMarks, runWithAccounts, unavailableText } from '../../domain/world/services.js';

/** The image-to-3D model (fal) and its list price per generation (docs/providers/fal.md § money). */
export const IMAGE_TO_3D = Object.freeze({ endpoint: 'fal-ai/trellis', usd: 0.02 });
/** The photos the pass reads, by extension, and their types. */
export const PHOTO_TYPES = Object.freeze({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' });
/** A cheap vision model with tools on OpenRouter. */
export const ARTICULATE_MODEL = 'anthropic/claude-haiku-5.5';
const ROUTE = ROUTES.openrouter;
const FAL = 'https://fal.run';

// ── image to 3D ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One photo through fal's image to 3D: the GLB's bytes and fal's answer. A limited or refused account moves to the next. */
export async function imageTo3d({ image, mime, accounts, fetch: fetchImpl = fetch, marks = memoryMarks(), now = () => Date.now(), endpoint = IMAGE_TO_3D.endpoint, record = [], timeoutMs = 600_000 }) {
    const keys = accounts.map(a => a.fields?.API_KEY).filter(Boolean);
    const scrub = s => { let t = String(s ?? ''); for (const k of keys) if (k.length >= 6) t = t.split(k).join('[key]'); return t.slice(0, 300); };
    const out = await runWithAccounts({
        service: 'fal', accounts, marks, needs: ['fal.API_KEY'], now, repeatable: true,
        async call(account) {
            const res = await fetchImpl(`${FAL}/${endpoint}`, { method: 'POST', headers: { authorization: `Key ${account.fields.API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ image_url: `data:${mime};base64,${Buffer.from(image).toString('base64')}` }), signal: AbortSignal.timeout(timeoutMs) });
            const body = await res.text();
            return { value: { status: res.status, ok: res.ok, body }, answer: { status: res.status, headers: Object.fromEntries(res.headers ?? []), body } };
        },
    });
    if (out.unavailable) throw Error(unavailableText(out.unavailable));
    const { status, ok, body } = out.value;
    if (!ok) throw Error(`fal ${endpoint} answered ${status}: ${scrub(body)}`);
    const answer = JSON.parse(body);
    record.push({ provider: 'fal', endpoint, account: out.account.id, answer });
    const url = answer?.model_mesh?.url;
    if (typeof url !== 'string') throw Error(`fal ${endpoint} answered with no model_mesh.url`);
    const got = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!got.ok) throw Error(`the GLB fal made could not be fetched (${got.status})`);
    return { glb: new Uint8Array(await got.arrayBuffer()), answer, account: out.account.id, usd: IMAGE_TO_3D.usd };
}

// ── the mesh ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A GLB's triangles in mm, Z up, as one flat array of corners (9 numbers a triangle), its box's bottom at z = 0 and
 * centred on x and y: the frame every tool answers in.
 */
export function meshOf(glb) {
    const bytes = glb instanceof Uint8Array ? glb : new Uint8Array(glb);
    const parts = parseGLB(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const n = parts.reduce((s, p) => s + p.positions.length, 0);
    const tris = new Float64Array(n);
    let at = 0;
    for (const p of parts) { tris.set(p.positions, at); at += p.positions.length; }
    const box = boxOf(tris);
    const shift = [-(box.min[0] + box.max[0]) / 2, -(box.min[1] + box.max[1]) / 2, -box.min[2]];
    for (let i = 0; i < tris.length; i++) tris[i] += shift[i % 3];
    return tris;
}
function boxOf(tris) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < tris.length; i++) { const j = i % 3; if (tris[i] < min[j]) min[j] = tris[i]; if (tris[i] > max[j]) max[j] = tris[i]; }
    return { min, max };
}
const r1 = v => Math.round(v * 10) / 10;
const boxText = b => ({ min: b.min.map(r1), max: b.max.map(r1), size: b.max.map((v, i) => r1(v - b.min[i])) });
/** The mesh scaled about its frame's origin so that its height is `heightMm`. */
export function scaleMesh(tris, heightMm) {
    const h = boxOf(tris).max[2];
    const k = heightMm / h, out = new Float64Array(tris.length);
    for (let i = 0; i < tris.length; i++) out[i] = tris[i] * k;
    return out;
}

/** The mesh's connected pieces (corners welded at 1/2000 of its size), the largest first, with their boxes. */
export function meshPieces(tris, limit = 12) {
    const box = boxOf(tris), q = Math.max(...box.max.map((v, i) => v - box.min[i])) / 2000;
    const ids = new Map(), parent = [];
    const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const vertex = i => { const k = `${Math.round(tris[i] / q)},${Math.round(tris[i + 1] / q)},${Math.round(tris[i + 2] / q)}`; let id = ids.get(k); if (id === undefined) { id = parent.length; parent.push(id); ids.set(k, id); } return id; };
    const corner = [];
    for (let t = 0; t < tris.length; t += 9) {
        const a = vertex(t), b = vertex(t + 3), c = vertex(t + 6);
        corner.push(a);
        parent[find(b)] = find(a); parent[find(c)] = find(a);
    }
    const groups = new Map();
    corner.forEach((v, t) => { const g = find(v); let e = groups.get(g); if (!e) groups.set(g, e = { triangles: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }); e.triangles++; for (let k = 0; k < 9; k++) { const j = k % 3, val = tris[t * 9 + k]; if (val < e.min[j]) e.min[j] = val; if (val > e.max[j]) e.max[j] = val; } });
    const all = [...groups.values()].sort((a, b) => b.triangles - a.triangles);
    return { pieces: all.length, largest: all.slice(0, limit).map(g => ({ triangles: g.triangles, ...boxText(g) })) };
}

/** The triangles whose centres lie in a box: how many, and the box of their corners. */
export function meshRegion(tris, min, max) {
    const inside = [Infinity, Infinity, Infinity].map((_, i) => [min[i], max[i]]);
    let count = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let t = 0; t < tris.length; t += 9) {
        let ok = true;
        for (let j = 0; j < 3 && ok; j++) { const c = (tris[t + j] + tris[t + 3 + j] + tris[t + 6 + j]) / 3; ok = c >= inside[j][0] && c <= inside[j][1]; }
        if (!ok) continue;
        count++;
        for (let k = 0; k < 9; k++) { const j = k % 3; if (tris[t + k] < lo[j]) lo[j] = tris[t + k]; if (tris[t + k] > hi[j]) hi[j] = tris[t + k]; }
    }
    return count ? { triangles: count, ...boxText({ min: lo, max: hi }) } : { triangles: 0 };
}

/**
 * Three orthographic depth pictures of the mesh (PNG), nearer is lighter, with a grid line every `grid` mm: from the
 * front (looking along +y: x right, z up), from the right side (looking along −x: y right, z up) and from above
 * (looking down −z: x right, y up). Each says the model coordinates of its edges.
 */
export function meshViews(tris, px = 320) {
    const box = boxOf(tris), size = box.max.map((v, i) => v - box.min[i]);
    const grid = niceGrid(Math.max(...size));
    // [right axis, up axis, depth axis, depth sign (+1: smaller value is nearer)]
    const views = [
        { name: 'front', note: 'looking along +y: x to the right, z up', u: 0, v: 2, d: 1, near: -1 },
        { name: 'right side', note: 'looking along -x: y to the right, z up', u: 1, v: 2, d: 0, near: 1 },
        { name: 'top', note: 'looking down -z: x to the right, y up', u: 0, v: 1, d: 2, near: 1 },
    ];
    return views.map(view => {
        const s = px / Math.max(size[view.u], size[view.v]);
        const w = Math.max(1, Math.ceil(size[view.u] * s)), h = Math.max(1, Math.ceil(size[view.v] * s));
        const depth = new Float64Array(w * h).fill(-Infinity);
        const toPx = p => [(p[view.u] - box.min[view.u]) * s, (box.max[view.v] - p[view.v]) * s, view.near > 0 ? p[view.d] : -p[view.d]];
        for (let t = 0; t < tris.length; t += 9) {
            const a = toPx([tris[t], tris[t + 1], tris[t + 2]]), b = toPx([tris[t + 3], tris[t + 4], tris[t + 5]]), c = toPx([tris[t + 6], tris[t + 7], tris[t + 8]]);
            raster(a, b, c, w, h, depth);
        }
        let lo = Infinity, hi = -Infinity;
        for (const z of depth) if (z > -Infinity) { if (z < lo) lo = z; if (z > hi) hi = z; }
        const rgb = new Uint8Array(w * h * 3).fill(24);
        for (let i = 0; i < w * h; i++) if (depth[i] > -Infinity) { const g = 70 + Math.round(185 * (hi > lo ? (depth[i] - lo) / (hi - lo) : 1)); rgb[i * 3] = g; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = g; }
        const line = (i, on) => { if (on) { rgb[i * 3] = 220; rgb[i * 3 + 1] = 60; rgb[i * 3 + 2] = 40; } };
        for (let g = Math.ceil(box.min[view.u] / grid) * grid; g <= box.max[view.u]; g += grid) { const x = Math.round((g - box.min[view.u]) * s); if (x >= 0 && x < w) for (let y = 0; y < h; y += 2) line(y * w + x, true); }
        for (let g = Math.ceil(box.min[view.v] / grid) * grid; g <= box.max[view.v]; g += grid) { const y = Math.round((box.max[view.v] - g) * s); if (y >= 0 && y < h) for (let x = 0; x < w; x += 2) line(y * w + x, true); }
        const axes = 'xyz';
        return {
            name: view.name,
            text: `${view.name} view (${view.note}); left edge ${axes[view.u]} = ${r1(box.min[view.u])}, right edge ${axes[view.u]} = ${r1(box.max[view.u])}, bottom edge ${axes[view.v]} = ${r1(box.min[view.v])}, top edge ${axes[view.v]} = ${r1(box.max[view.v])} mm; red dotted lines every ${grid} mm at multiples of ${grid}; lighter is nearer`,
            png: png(w, h, rgb),
        };
    });
}
const niceGrid = extent => [10, 20, 50, 100, 200, 500, 1000].find(g => extent / g <= 12) ?? 2000;
function raster(a, b, c, w, h, depth) {
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), maxX = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), maxY = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-12) return;
    for (let y = minY; y <= maxY; y++)
        for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5, py = y + 0.5;
            const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area, w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area, w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
            if (z > depth[y * w + x]) depth[y * w + x] = z;
        }
}
function png(w, h, rgb) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); }
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ── a proposal as code ──────────────────────────────────────────────────────────────────────────────────────────

const ID = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));
const n6 = x => Math.round(x * 1e6) / 1e6;
const sweepId = joint => `sweep_${joint}`;
/** How far a point is from a part's box (0 inside it). */
const boxDistance = (p, part) => Math.hypot(...p.map((x, i) => Math.max(0, Math.abs(x - part.center[i]) - part.size[i] / 2)));
/** How far from a part's box a hinge's anchor may be: 5 mm, or 5 % of the part's smallest size when that is more. */
const HINGE_REACH = part => Math.max(5, 0.05 * Math.min(...part.size));

/**
 * The shape problems of a proposal, each joint's by its id (a joint with a problem is refused before any sweep), and
 * the problems that refuse the whole proposal.
 */
export function proposalProblems(p) {
    const whole = [], joints = {};
    const parts = Array.isArray(p?.parts) ? p.parts : [];
    if (!parts.length) whole.push('a proposal names its parts');
    const partIds = new Set();
    for (const part of parts) {
        if (!ID.test(part?.id ?? '')) { whole.push(`a part's id must be a name of letters, digits and _ (${JSON.stringify(part?.id)})`); continue; }
        if (partIds.has(part.id)) whole.push(`two parts are called ${part.id}`);
        partIds.add(part.id);
        if (!finite3(part.center) || !finite3(part.size) || !part.size.every(s => s > 0)) whole.push(`part ${part.id}: center and size are three numbers (mm), each size above 0`);
    }
    const list = Array.isArray(p?.joints) ? p.joints : [];
    const jointIds = new Set(list.map(j => j?.id));
    for (const j of list) {
        if (!ID.test(j?.id ?? '')) { whole.push(`a joint's id must be a name of letters, digits and _ (${JSON.stringify(j?.id)})`); continue; }
        if (partIds.has(j.id)) { whole.push(`${j.id} names a part and a joint`); continue; }
        const why = [];
        if (!['revolute', 'prismatic'].includes(j.kind)) why.push(`kind must be revolute or prismatic (${JSON.stringify(j.kind)})`);
        if (!partIds.has(j.a)) why.push(`a names no part (${JSON.stringify(j.a)})`);
        if (!partIds.has(j.b)) why.push(`b names no part (${JSON.stringify(j.b)}): b is the part the joint is mounted on`);
        if (j.a === j.b) why.push('a and b are the same part');
        if (!finite3(j.anchor)) why.push('anchor is three numbers (mm)');
        else if (j.kind === 'revolute') {
            // A hinge is where the part it turns meets the part it is mounted on: its anchor touches both boxes.
            for (const side of ['a', 'b']) {
                const part = parts.find(x => x.id === j[side]);
                if (!part || !finite3(part.center) || !finite3(part.size)) continue;
                const gap = boxDistance(j.anchor, part), tol = HINGE_REACH(part);
                if (gap > tol) why.push(`the hinge's anchor is ${r1(gap)} mm from ${part.id} (${side}); a hinge lies where ${j.a} meets ${j.b}, within ${r1(tol)} mm of both`);
            }
        }
        if (!finite3(j.axis) || Math.hypot(...j.axis) < 1e-9) why.push('axis is three numbers, not all 0');
        const lim = j.limits;
        if (!Array.isArray(lim) || lim.length !== 2 || !lim.every(Number.isFinite) || !(lim[0] < lim[1])) why.push('limits are [lower, upper], lower below upper');
        else if (j.kind === 'revolute' && (lim[0] < -2 * Math.PI || lim[1] > 2 * Math.PI)) why.push('a revolute joint\'s limits are radians, within one turn each way');
        else if (lim[0] > 1e-9 || lim[1] < -1e-9) why.push('limits hold 0: each moving part is drawn at its joint\'s 0 (a door shut, a drawer in)');
        else if (j.seen !== undefined && !(Number.isFinite(j.seen) && j.seen >= lim[0] - 1e-9 && j.seen <= lim[1] + 1e-9)) why.push(`seen (the joint's value in the photo) is a number within its limits (${JSON.stringify(j.seen)})`);
        for (const [other, want] of Object.entries(j.requires ?? {})) {
            if (!jointIds.has(other)) why.push(`requires names no proposed joint ${other}`);
            const ok = typeof want === 'number' ? Number.isFinite(want) : Array.isArray(want) && want.length === 2 && want.every(Number.isFinite);
            if (!ok) why.push(`requires ${other}: a value or [lower, upper]`);
        }
        if (why.length) joints[j.id] = why.join('; ');
    }
    // A moving part is drawn closed (at its joint's 0): inside the body, or against it no farther out than its own
    // thickness. The body is the box of the parts no joint moves.
    const moved = new Set(list.map(j => j?.a));
    const fixed = parts.filter(x => !moved.has(x.id) && finite3(x.center) && finite3(x.size));
    if (fixed.length) {
        const lo = [0, 1, 2].map(i => Math.min(...fixed.map(x => x.center[i] - x.size[i] / 2))), hi = [0, 1, 2].map(i => Math.max(...fixed.map(x => x.center[i] + x.size[i] / 2)));
        for (const j of list) {
            const part = parts.find(x => x.id === j?.a);
            if (!part || !finite3(part.center) || !finite3(part.size) || !ID.test(j.id ?? '')) continue;
            const out = Math.max(...[0, 1, 2].map(i => Math.max(lo[i] - (part.center[i] - part.size[i] / 2), part.center[i] + part.size[i] / 2 - hi[i])));
            const allowed = Math.min(...part.size) + 2;
            if (out > allowed) joints[j.id] = [joints[j.id], `${part.id} at 0 reaches ${r1(out)} mm outside the body (the box of the parts no joint moves: ${JSON.stringify(boxText({ min: lo, max: hi }))}); draw it closed, inside the body or against it, no more than ${r1(allowed)} mm out`].filter(Boolean).join('; ');
        }
    }
    return { whole, joints };
}

const num = x => String(n6(x));
const vec = v => `[${v.map(num).join(', ')}]`;
const requiresText = r => `{{ ${Object.entries(r).map(([k, v]) => `${k}: ${typeof v === 'number' ? num(v) : vec(v)}`).join(', ')} }}`;

const meshId = part => `${part}_mesh`;
const dataRef = (file, len) => `{{ $file: ${JSON.stringify(file)}, mime: "application/octet-stream", encoding: "f64le", len: ${len} }}`;

/**
 * The `.3d.tsx` of a proposal with only `joints` (ids) kept as joints, each with its sweep check; the others are comments.
 * `meshes` ({ partId: { positions, indices } }, their data files under `assets`, from `meshFiles`) gives each part its
 * mesh: a `<meshBody>` fixed on the part's box, the box hidden. Each sweep judges the boxes only.
 */
export function articulatedCode(p, { keep, refused = {}, header = [], meshes = {}, assets = null }) {
    const name = String(p.name ?? 'Articulated asset').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 80) || 'Articulated asset';
    const lines = header.map(h => `// ${h}`);
    lines.push('export default () => (', `  <assembly name=${JSON.stringify(name)}>`);
    for (const part of p.parts) lines.push(`    <box id="${part.id}" name=${JSON.stringify(String(part.name ?? part.id).slice(0, 80))} center={${vec(part.center)}} size={${vec(part.size)}} operation="new" />`);
    for (const part of p.parts) {
        const m = meshes[part.id];
        if (!m) continue;
        const id = meshId(part.id), dir = `${assets}/${id}`;
        lines.push(`    <meshBody id="${id}" name=${JSON.stringify(`${String(part.name ?? part.id).slice(0, 80)} (mesh)`)} positions=${dataRef(`${dir}/positions.f64`, m.positions)} indices=${dataRef(`${dir}/indices.f64`, m.indices)} />`);
        lines.push(`    <body id="${part.id}" visible={false} />`);
        lines.push(`    <joint id="${id}_on_${part.id}" kind="fixed" a="${id}" b="${part.id}" anchor={${vec(part.center)}} />`);
    }
    for (const j of p.joints ?? []) {
        if (!keep.includes(j.id)) continue;
        const axisLen = Math.hypot(...j.axis), axis = j.axis.map(x => x / axisLen);
        const req = j.requires && Object.keys(j.requires).length ? ` requires=${requiresText(j.requires)}` : '';
        lines.push(`    <joint id="${j.id}" kind="${j.kind}" a="${j.a}"${j.b ? ` b="${j.b}"` : ''} anchor={${vec(j.anchor)}} axis={${vec(axis)}} limits={${vec(j.limits)}}${req} />`);
    }
    const boxes = `[${p.parts.map(x => JSON.stringify(x.id)).join(', ')}]`;
    for (const id of keep) lines.push(`    <check id="${sweepId(id)}" kind="interference" bodies={${boxes}} sweep={{ joints: ["${id}"] }} />`);
    for (const [id, why] of Object.entries(refused)) lines.push(`    {/* refused joint ${id}: ${String(why).replace(/\*\//g, '* /').replace(/\s+/g, ' ').slice(0, 400)} */}`);
    lines.push('  </assembly>', ');', '');
    return lines.join('\n');
}

// ── the mesh per part, and how well the boxes fit it ────────────────────────────────────────────────────────────

/** A rigid motion p ↦ r·p + t (r row-major 3 × 3). */
const ID_MOTION = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
const apply = (m, p) => [0, 1, 2].map(i => m.r[i * 3] * p[0] + m.r[i * 3 + 1] * p[1] + m.r[i * 3 + 2] * p[2] + m.t[i]);
const compose = (a, b) => { const r = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a.r[i * 3] * b.r[j] + a.r[i * 3 + 1] * b.r[3 + j] + a.r[i * 3 + 2] * b.r[6 + j]); return { r, t: apply(a, b.t) }; };
const invert = m => { const r = [m.r[0], m.r[3], m.r[6], m.r[1], m.r[4], m.r[7], m.r[2], m.r[5], m.r[8]]; const t = apply({ r, t: [0, 0, 0] }, m.t); return { r, t: t.map(x => -x) }; };
/** A joint's motion at a value: a turn about its axis through its anchor (right hand), or a slide along its axis. */
function jointMotion(j, v) {
    const n = Math.hypot(...j.axis), [x, y, z] = j.axis.map(a => a / n);
    if (j.kind === 'prismatic') return { r: ID_MOTION.r, t: [x * v, y * v, z * v] };
    const c = Math.cos(v), s = Math.sin(v), k = 1 - c;
    const r = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
    const ra = apply({ r, t: [0, 0, 0] }, j.anchor);
    return { r, t: j.anchor.map((a, i) => a - ra[i]) };
}
/**
 * Where each part stands with the joints at `values` (by joint id; a joint not named stays at 0), as a motion from the
 * pose the file draws: a joint moves its `a` relative to its `b`, and carries what is jointed to `a`.
 */
export function partMotions(p, values = {}) {
    const by = new Map((p.joints ?? []).filter(j => finite3(j?.anchor) && finite3(j?.axis) && Math.hypot(...j.axis) > 1e-9).map(j => [j.a, j]));
    const out = new Map();
    const of = (id, depth = 0) => {
        if (out.has(id)) return out.get(id);
        const j = by.get(id);
        const m = !j || depth > 32 ? ID_MOTION : compose(j.b && j.b !== id ? of(j.b, depth + 1) : ID_MOTION, jointMotion(j, Number(values[j.id] ?? 0) || 0));
        out.set(id, m);
        return m;
    };
    for (const part of p.parts ?? []) of(part.id);
    return out;
}
/** The joints' values in the photo: each joint's `seen` (0 when it says none). */
export const seenValues = p => Object.fromEntries((p.joints ?? []).map(j => [j.id, Number.isFinite(j?.seen) ? j.seen : 0]));

/** A box whose face the mesh fills less than FILL_SAID of is said; so is a mesh more than OUTSIDE_SAID outside the boxes. */
const FILL_SAID = 0.8, OUTSIDE_SAID = 0.1, FILL_CELLS = 20;
const triArea = (t, i) => { const u = [t[i + 3] - t[i], t[i + 4] - t[i + 1], t[i + 5] - t[i + 2]], v = [t[i + 6] - t[i], t[i + 7] - t[i + 1], t[i + 8] - t[i + 2]]; return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; };

/**
 * The mesh cut into the parts of a proposal, and the fit of its boxes. Each triangle goes to the part whose box, with
 * the joints at the photo's values (`seen`), is nearest its centre (the smallest such box when several hold it), and is
 * moved with that part back to the pose the file draws. A triangle farther than `tolerance` from every box is outside:
 * it still goes to the nearest part, so no mesh is lost, and its area counts in `fit.outside`.
 * → { parts: { id: Float64Array of triangles }, fit: { tolerance, outside, parts: { id: { triangles, fill, face } }, flags } }
 * `fill` is the share of the box's largest face (`face`: its two longest sides, as "xz") that the part's mesh covers,
 * seen through the box's third side: a top panel wider than the cabinet it closes fills only the cabinet's share.
 */
export function splitMesh(tris, p, { tolerance = null } = {}) {
    const parts = (p.parts ?? []).filter(x => ID.test(x?.id ?? '') && finite3(x.center) && finite3(x.size));
    const box = boxOf(tris), tol = tolerance ?? Math.max(5, 0.01 * Math.max(...box.max.map((v, i) => v - box.min[i])));
    const motions = partMotions(p, seenValues(p)), back = new Map(parts.map(x => [x.id, invert(motions.get(x.id) ?? ID_MOTION)]));
    const volume = x => x.size[0] * x.size[1] * x.size[2];
    const lists = new Map(parts.map(x => [x.id, []]));
    let area = 0, outside = 0;
    for (let t = 0; t < tris.length; t += 9) {
        const c = [0, 1, 2].map(i => (tris[t + i] + tris[t + 3 + i] + tris[t + 6 + i]) / 3);
        let best = null, bestD = Infinity;
        for (const x of parts) {
            const d = boxDistance(apply(back.get(x.id), c), x);
            if (!best || d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && volume(x) < volume(best))) { best = x; bestD = d; }
        }
        if (!best) continue;
        const a = triArea(tris, t);
        area += a;
        if (bestD > tol) outside += a;
        const m = back.get(best.id), list = lists.get(best.id);
        for (let k = 0; k < 9; k += 3) list.push(...apply(m, [tris[t + k], tris[t + k + 1], tris[t + k + 2]]));
    }
    const out = {}, fit = { tolerance: r1(tol), outside: area ? Math.round(1000 * outside / area) / 1000 : 0, parts: {}, flags: [] };
    for (const x of parts) {
        const own = Float64Array.from(lists.get(x.id));
        if (own.length) out[x.id] = own;
        const { fill, face } = faceFill(own, x, tol);
        fit.parts[x.id] = { triangles: own.length / 9, fill, face };
        if (fill < FILL_SAID) fit.flags.push(`${x.id}: its mesh fills ${Math.round(100 * fill)}% of the box's ${face} face (${face.split('').map(a => r1(x.size['xyz'.indexOf(a)])).join(' x ')} mm); the box is larger than what the mesh shows of the part`);
    }
    if (fit.outside > OUTSIDE_SAID) fit.flags.push(`${Math.round(100 * fit.outside)}% of the mesh's area lies more than ${fit.tolerance} mm outside every box (the joints at their seen values): a part the photo shows has no box, or a box is not where its part is`);
    return { parts: out, fit };
}
/** The share of a part's box's largest face that the points of its triangles inside the box cover (a grid of cells). */
function faceFill(own, part, tol) {
    const [u, v] = [0, 1, 2].sort((a, b) => part.size[b] - part.size[a] || a - b).slice(0, 2).sort();
    const cell = Math.max(part.size[u], part.size[v]) / FILL_CELLS, nu = Math.max(1, Math.round(part.size[u] / cell)), nv = Math.max(1, Math.round(part.size[v] / cell));
    const hit = new Uint8Array(nu * nv), lo = part.center.map((c, i) => c - part.size[i] / 2);
    const mark = q => {
        for (let i = 0; i < 3; i++) if (q[i] < lo[i] - tol || q[i] > lo[i] + part.size[i] + tol) return;
        const iu = Math.min(nu - 1, Math.max(0, Math.floor((q[u] - lo[u]) / part.size[u] * nu))), iv = Math.min(nv - 1, Math.max(0, Math.floor((q[v] - lo[v]) / part.size[v] * nv)));
        hit[iu * nv + iv] = 1;
    };
    for (let t = 0; t < own.length; t += 9) {
        const a = [own[t], own[t + 1], own[t + 2]], b = [own[t + 3], own[t + 4], own[t + 5]], c = [own[t + 6], own[t + 7], own[t + 8]];
        const edge = Math.max(Math.hypot(...a.map((x, i) => x - b[i])), Math.hypot(...b.map((x, i) => x - c[i])), Math.hypot(...c.map((x, i) => x - a[i])));
        const n = Math.min(48, Math.max(1, Math.ceil(2 * edge / cell)));
        for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) { const k = n - i - j; mark([0, 1, 2].map(d => (a[d] * i + b[d] * j + c[d] * k) / n)); }
    }
    return { fill: Math.round(100 * hit.reduce((s, x) => s + x, 0) / hit.length) / 100, face: 'xyz'[u] + 'xyz'[v] };
}
// ── the fit search ──────────────────────────────────────────────────────────────────────────────────────────────
//
// A deterministic search, not a model: for each joint, the hinge's place, the axis's direction near the model's and
// the value the photo shows (`seen`) that let the moving part's box hold the most of the mesh no other box holds.
// Bounds around the model's guess: the anchor (alone, or with its part's box) within FIT_REACH of where the model
// put it, the axis within FIT_TILT, `seen` within the limits or past the upper one by FIT_PAST (a revolute joint) or
// half the part's length along its axis (a prismatic one); the limits then grow to hold it. Every candidate keeps the
// proposal's shape rules (proposalProblems: a hinge where its parts meet, a part drawn closed). The score is smooth so
// that the search can settle: each mesh point no other box holds counts 1 inside the moving box and less as it lies
// farther from it, to 0 at a quarter of the part's largest side.

/** How far the search may move a joint's anchor (each of two ways across its axis): a quarter of its part's largest side, at least 25 mm. */
const FIT_REACH = part => Math.max(25, 0.25 * Math.max(...part.size));
const FIT_TILT = 10 * Math.PI / 180, FIT_PAST = Math.PI / 4;
/**
 * A searched joint is offered only when it raises its part's fill less the mesh outside (splitMesh's own measure) by
 * this much: a smaller gain is the noise of a coarse mesh, not a fit.
 */
const FIT_GAIN = 0.05;
const unit = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Two unit vectors across an axis. */
function across(axis) {
    const n = unit(axis), e1 = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [e1, cross(n, e1)];
}
/** The volume two boxes share. */
const overlap = (a, b) => [0, 1, 2].reduce((v, i) => v * Math.max(0, Math.min(a.center[i] + a.size[i] / 2, b.center[i] + b.size[i] / 2) - Math.max(a.center[i] - a.size[i] / 2, b.center[i] - b.size[i] / 2)), 1);
const angleBetween =(a, b) => Math.acos(Math.min(1, Math.abs(a.reduce((s, x, i) => s + x * b[i], 0)) / (Math.hypot(...a) * Math.hypot(...b))));

/** Points over the mesh's surface, each weighted by the area it stands for (at most about 40,000). */
function surfacePoints(tris) {
    const box = boxOf(tris);
    let h = Math.max(...box.max.map((v, i) => v - box.min[i])) / 80;
    const edgeOf = t => Math.max(Math.hypot(tris[t + 3] - tris[t], tris[t + 4] - tris[t + 1], tris[t + 5] - tris[t + 2]), Math.hypot(tris[t + 6] - tris[t + 3], tris[t + 7] - tris[t + 4], tris[t + 8] - tris[t + 5]), Math.hypot(tris[t] - tris[t + 6], tris[t + 1] - tris[t + 7], tris[t + 2] - tris[t + 8]));
    const steps = () => { const out = []; for (let t = 0; t < tris.length; t += 9) out.push(Math.min(24, Math.max(1, Math.ceil(edgeOf(t) / h)))); return out; };
    let n = steps();
    while (n.reduce((s, k) => s + (k + 1) * (k + 2) / 2, 0) > 40_000) { h *= 1.5; n = steps(); }
    const pts = [], w = [];
    n.forEach((k, idx) => {
        const t = idx * 9, count = (k + 1) * (k + 2) / 2, each = triArea(tris, t) / count;
        for (let i = 0; i <= k; i++) for (let j = 0; i + j <= k; j++) { const l = k - i - j; pts.push([0, 1, 2].map(d => (tris[t + d] * i + tris[t + 3 + d] * j + tris[t + 6 + d] * l) / k)); w.push(each); }
    });
    return { pts, w };
}

/** The proposal with one joint (and its part, when `move` moves it) replaced. */
function withJoint(p, j, { anchor, axis, seen, limits, move = null }) {
    const joint = { ...j, anchor, axis, seen, limits };
    return {
        ...p,
        parts: p.parts.map(x => x.id === j.a && move ? { ...x, center: x.center.map((c, i) => c + move[i]) } : x),
        joints: p.joints.map(o => o.id === j.id ? joint : o),
    };
}

/**
 * Pattern search (Hooke and Jeeves), which maximises f: each coordinate up and down by its step, keeping each gain;
 * after a gain, the same move again (a valley that no one coordinate follows); no gain halves the steps.
 */
function patternSearch(f, x0, step, lo, hi, least, maxEvals) {
    const clamp = (v, k) => Math.min(hi[k], Math.max(lo[k], v));
    let evals = 0;
    const at = x => { evals++; return f(x); };
    const explore = (x, fx, st) => {
        for (let k = 0; k < x.length; k++)
            for (const sign of [1, -1]) {
                const y = x.slice();
                y[k] = clamp(x[k] + sign * st[k], k);
                if (y[k] === x[k]) continue;
                const fy = at(y);
                if (fy > fx + 1e-12) { x = y; fx = fy; break; }
            }
        return { x, fx };
    };
    let x = x0.slice(), fx = at(x), st = step.slice();
    while (evals < maxEvals) {
        const e = explore(x, fx, st);
        if (e.fx > fx + 1e-12) {
            let prev = x;
            x = e.x; fx = e.fx;
            while (evals < maxEvals) {
                const jump = x.map((v, k) => clamp(2 * v - prev[k], k)), fj = at(jump), ej = explore(jump, fj, st);
                if (!(ej.fx > fx + 1e-12)) break;
                prev = x; x = ej.x; fx = ej.fx;
            }
            continue;
        }
        if (st.every((s, k) => s <= least[k])) break;
        st = st.map((s, k) => Math.max(least[k] / 2, s / 2));
    }
    return { x, fx };
}

/** A joint's fit measure, splitMesh's own: its moving part's fill less the share of the mesh outside every box. */
const fitScore = (fit, part) => (fit.parts[part]?.fill ?? 0) - fit.outside;

/**
 * Search each joint of a proposal for the hinge place, axis and `seen` that fit the mesh best (the rules above).
 * Each joint is searched with the others as the model gave them. → { joints: { id: { variants, before } } }: for each
 * joint whose search raised its fit by FIT_GAIN or more, its variants in the order to try them (the hinge moved,
 * then the hinge where the model put it and only the axis and `seen` searched), each `{ joint, move, fit, score }`.
 */
export function searchJoints(tris, p, { tolerance = null } = {}) {
    const box = boxOf(tris), tol = tolerance ?? Math.max(5, 0.01 * Math.max(...box.max.map((v, i) => v - box.min[i])));
    const { pts, w } = surfacePoints(tris);
    const out = {};
    const base = splitMesh(tris, p, { tolerance: tol }).fit;
    for (const j of p.joints ?? []) {
        const part = p.parts.find(x => x.id === j.a);
        if (!part || !finite3(part.center) || !finite3(part.size) || !finite3(j.anchor) || !finite3(j.axis) || Math.hypot(...j.axis) < 1e-9) continue;
        if (!['revolute', 'prismatic'].includes(j.kind) || !Array.isArray(j.limits) || !(j.limits[0] < j.limits[1])) continue;
        // The mesh no other box holds, with every joint at the model's values.
        const motions = partMotions(p, seenValues(p)), others = p.parts.filter(x => x.id !== part.id && finite3(x.center) && finite3(x.size));
        const backs = others.map(x => [x, invert(motions.get(x.id) ?? ID_MOTION)]);
        const free = [];
        pts.forEach((q, i) => { if (backs.every(([x, m]) => boxDistance(apply(m, q), x) > tol)) free.push(i); });
        const freeW = free.reduce((s, i) => s + w[i], 0);
        if (!freeW) continue;
        const reach = FIT_REACH(part), fade = 0.25 * Math.max(...part.size);
        const [e1, e2] = across(j.axis), n = unit(j.axis);
        const revolute = j.kind === 'revolute';
        const along = Math.abs(part.size.reduce((s, v, i) => s + v * n[i], 0));
        const top = revolute ? Math.min(2 * Math.PI, j.limits[1] + FIT_PAST) : j.limits[1] + 0.5 * along;
        const guess = Math.min(top, Math.max(j.limits[0], Number.isFinite(j.seen) ? j.seen : 0));
        // x: [seen, tilt1, tilt2, anchor1, anchor2, part1, part2] (a prismatic joint's anchor does not move it: only the first three)
        const candidate = x => {
            const axis = unit(n.map((c, i) => c + Math.tan(x[1]) * e1[i] + Math.tan(x[2]) * e2[i]));
            const shift = (a, b) => e1.map((c, i) => a * c + b * e2[i]);
            const move = revolute && (x[5] || x[6]) ? shift(x[5], x[6]) : null;
            const anchor = revolute ? j.anchor.map((c, i) => c + shift(x[3] + x[5], x[4] + x[6])[i]) : j.anchor;
            const seen = n6(x[0]), limits = [j.limits[0], Math.max(j.limits[1], Math.ceil(seen * 100) / 100)];
            return { anchor: anchor.map(n6), axis: axis.map(n6), seen, limits, move: move?.map(n6) ?? null };
        };
        const score = x => {
            if (Math.hypot(x[1], x[2]) > FIT_TILT) return -Infinity;
            const c = candidate(x), q = withJoint(p, j, c);
            const shape = proposalProblems(q);
            if (shape.whole.length || shape.joints[j.id]) return -Infinity;
            const moved = q.parts.find(y => y.id === part.id);
            // A part moved with its hinge may not sink further into another box when shut: its sweep would collide.
            if (c.move && others.some(x => overlap(moved, x) > overlap(part, x) + 1e-6)) return -Infinity;
            const back = invert(partMotions(q, seenValues(q)).get(part.id) ?? ID_MOTION);
            let s = 0;
            for (const i of free) s += w[i] * (1 - Math.min(1, boxDistance(apply(back, pts[i]), moved) / fade));
            // A tie goes to the candidate nearest the model's guess.
            const away = Math.abs(x[0] - guess) / Math.max(1e-9, top - j.limits[0]) + (Math.hypot(x[1], x[2]) / FIT_TILT) + x.slice(3).reduce((t, v) => t + Math.abs(v), 0) / reach;
            return s / freeW - 1e-4 * away;
        };
        const lo = [j.limits[0], -FIT_TILT, -FIT_TILT, -reach, -reach, -reach, -reach], hi = [top, FIT_TILT, FIT_TILT, reach, reach, reach, reach];
        const step = [(top - j.limits[0]) / 8, FIT_TILT / 2, FIT_TILT / 2, reach / 2, reach / 2, reach / 2, reach / 2];
        const least = [revolute ? 0.002 : 0.25, 0.0005, 0.0005, 0.25, 0.25, 0.25, 0.25];
        const dims = revolute ? 7 : 3;
        const run = fixedPlace => {
            const k = fixedPlace ? 3 : dims, cut = v => v.slice(0, k), pad = x => [...x, 0, 0, 0, 0, 0, 0, 0].slice(0, 7);
            const starts = [guess, ...Array.from({ length: 8 }, (_, i) => j.limits[0] + (i + 0.5) * (top - j.limits[0]) / 8)];
            let best = null;
            for (const s0 of starts) {
                const r = patternSearch(x => score(pad(x)), cut([s0, 0, 0, 0, 0, 0, 0]), cut(step), cut(lo), cut(hi), cut(least), 3000);
                if (!best || r.fx > best.fx + 1e-12) best = r;
            }
            return best.fx > -Infinity ? candidate(pad(best.x)) : null;
        };
        const before = fitScore(base, part.id), variants = [];
        for (const fixedPlace of revolute ? [false, true] : [true]) {
            const c = run(fixedPlace);
            if (!c) continue;
            const fit = splitMesh(tris, withJoint(p, j, c), { tolerance: tol }).fit, gain = fitScore(fit, part.id) - before;
            if (gain >= FIT_GAIN && !variants.some(v => JSON.stringify(v.joint) === JSON.stringify(c))) variants.push({ joint: c, fit, score: before + gain });
        }
        if (variants.length) out[j.id] = { variants, before };
    }
    return { joints: out, fit: base };
}

/** What a searched joint changed, in words for the file's header. */
function changeText(j, c) {
    const moved = Math.hypot(...c.anchor.map((v, i) => v - j.anchor[i])), turned = angleBetween(j.axis, c.axis) * 180 / Math.PI;
    const was = Number.isFinite(j.seen) ? j.seen : 0, unitOf = j.kind === 'revolute' ? 'rad' : 'mm';
    return [
        `hinge moved ${r1(moved)} mm${c.move ? ` with ${j.a}'s box` : ''}`,
        `axis turned ${r1(turned)} deg`,
        `seen ${r1(was * 100) / 100} -> ${r1(c.seen * 100) / 100} ${unitOf}`,
        ...(c.limits[1] !== j.limits[1] ? [`limits [${j.limits.map(num).join(', ')}] -> [${c.limits.map(num).join(', ')}]`] : []),
    ].join(', ');
}
/** The file's header lines of the fit search: what it changed, and the fit before and after (`after`: splitMesh's fit of the result). */
export function searchHeader(done, after) {
    const movers = [...new Set((done.proposal.joints ?? []).map(j => j.a))];
    const searched = 'The fit search (a deterministic search of each joint\'s hinge place, axis and seen value against the mesh, not a model)';
    if (Object.keys(done.changed).length)
        return [`${searched} changed:`, ...Object.entries(done.changed).map(([id, t]) => `  ${id}: ${t}`), `  before: ${fitText(done.before, movers)}`, `  after: ${fitText(after, movers)}`];
    return [`${searched} changed no joint:`, done.tried.length
        ? `  each joint it moved (${done.tried.join(', ')}) failed its sweep there, so the model's stands (${fitText(after, movers)})`
        : `  within its bounds no joint's fit rose ${FIT_GAIN * 100} points (${fitText(after, movers)})`];
}
const fitText = (fit, ids) => `${Math.round(100 * fit.outside)}% of the mesh outside every box; ${ids.map(id => `${id} fills ${Math.round(100 * (fit.parts[id]?.fill ?? 0))}%`).join(', ')}`;

/**
 * The fit search, then the sweeps: each joint whose search raised its fit is tried as searched, and a variant whose
 * sweep fails falls back to the next, then to the model's joint. → { proposal, code, works, refused, notes, changed: { id:
 * what changed }, tried: [ids the search moved, before the sweeps], before: the model's fit }
 */
export async function refitProposal(tris, judged, { service, check, header = [] }) {
    const p = judged.proposal, found = searchJoints(tris, p);
    const ids = Object.keys(found.joints);
    if (!ids.length) return { ...judged, changed: {}, tried: [], before: found.fit };
    const pick = Object.fromEntries(ids.map(id => [id, 0]));
    const build = () => {
        let q = p;
        for (const id of ids) { const v = found.joints[id].variants[pick[id]]; if (v) q = withJoint(q, q.joints.find(j => j.id === id), v.joint); }
        return q;
    };
    for (let round = 0; round < 4; round++) {
        const q = build(), r = await judgeProposal(q, { service, check, header });
        if (r.problems) throw Error(`the searched proposal could not be judged: ${r.problems.join('; ')}`);
        // A searched joint whose sweep fails falls back to its next variant, at last to the model's own joint.
        let more = false;
        for (const id of ids) if (pick[id] < found.joints[id].variants.length && !r.works.includes(id)) { pick[id]++; more = true; }
        if (!more) {
            const changed = {};
            for (const id of ids) { const v = found.joints[id].variants[pick[id]]; if (v) changed[id] = changeText(p.joints.find(j => j.id === id), v.joint); }
            return { ...judged, proposal: q, code: r.code, works: r.works, refused: r.refused, notes: r.notes, changed, tried: ids, before: found.fit };
        }
    }
    return { ...judged, changed: {}, tried: ids, before: found.fit };
}

/**
 * The parts' meshes as the data files of a `.3d.tsx` (little-endian doubles, docs/formats.md § data files): each
 * part's corners welded where they are the same point, under `<assets>/<part>_mesh/`. → { files: { path: bytes },
 * meshes: { partId: { positions, indices } } (the lengths articulatedCode names) }
 */
export function meshFiles(parts, assets) {
    const files = {}, meshes = {};
    for (const [id, own] of Object.entries(parts)) {
        const at = new Map(), positions = [], indices = [];
        for (let i = 0; i < own.length; i += 3) {
            const p = [n6(own[i]), n6(own[i + 1]), n6(own[i + 2])], key = p.join(',');
            let k = at.get(key);
            if (k === undefined) { k = positions.length / 3; at.set(key, k); positions.push(...p); }
            indices.push(k);
        }
        const dir = `${assets}/${meshId(id)}`;
        files[`${dir}/positions.f64`] = new Uint8Array(Float64Array.from(positions).buffer);
        files[`${dir}/indices.f64`] = new Uint8Array(Float64Array.from(indices).buffer);
        meshes[id] = { positions: positions.length, indices: indices.length };
    }
    return { files, meshes };
}

/**
 * Each proposed joint judged by its sweep on the local 3D design service. A joint is refused when its shape is wrong,
 * its sweep finds a clash, or its sweep cannot run (its reason: no limits to sweep, a `requires` outside the other
 * joint's limits …). Refusing a joint can refuse one that requires it, so the checks run again over the joints left
 * until every joint left passes. → { code, works: [ids], refused: { id: reason } }
 */
export async function judgeProposal(p, { service, check, header = [], fileName = 'asset.3d.tsx' }) {
    const { whole, joints: shape } = proposalProblems(p);
    if (whole.length) return { code: null, works: [], refused: {}, problems: whole };
    const refused = { ...shape };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cagi-articulate-'));
    try {
        for (let round = 0; round < 8; round++) {
            for (const j of p.joints ?? []) {
                const lost = Object.keys(j.requires ?? {}).find(other => other in refused);
                if (!(j.id in refused) && lost) refused[j.id] = `it requires ${lost}, which is refused`;
            }
            const keep = (p.joints ?? []).map(j => j.id).filter(id => !(id in refused));
            const code = articulatedCode(p, { keep, refused, header });
            if (!keep.length) return { code, works: [], refused, notes: {} };
            await writeFile(path.join(dir, fileName), code);
            const report = await checkOnce(check, dir, fileName, service);
            if (report.error) return { code: null, works: [], refused, problems: [String(report.error.message ?? report.error)] };
            let more = false;
            const notes = {};
            for (const id of keep) {
                const c = report.checks?.find(x => x.id === sweepId(id));
                if (c?.status === 'passed') {
                    // A pass names the pairs whose contact between two poses it could not rule out: said, not refused.
                    const open = c.data?.sweep?.proof?.unproved ?? [];
                    if (open.length) notes[id] = `passed; between poses a contact is not ruled out for ${open.map(u => `${u.a}/${u.b}`).join(', ')} (least distance ${r1(c.data.sweep.least?.distance ?? 0)} mm)`;
                    continue;
                }
                const found = (report.findings ?? []).filter(f => f.check === sweepId(id) && !f.suppressedBy && f.severity === 'error');
                const said = found.slice(0, 3).map(f => f.message).join('; ');
                refused[id] = c?.status !== 'failed' ? `its sweep cannot run: ${c?.reason ?? 'the check did not run'}`
                    : found.some(f => f.rule === 'clash') ? `its sweep collides: ${said}` : `its sweep fails: ${said || 'the check failed'}`;
                more = true;
            }
            if (!more) return { code, works: keep, refused, notes };
        }
        throw Error('the joints did not settle in 8 rounds of checks');
    }
    finally { await rm(dir, { recursive: true, force: true }); }
}
async function checkOnce(check, folder, file, service) {
    let report;
    const exit = process.exitCode;
    try { await check([file, '--folder', folder], v => { report = v; }, { say: () => { }, service }); }
    finally { process.exitCode = exit; }
    return report ?? { error: 'the check wrote no report' };
}

// ── the model agent ─────────────────────────────────────────────────────────────────────────────────────────────

const SYSTEM = `You turn a photo of an object and a 3D mesh generated from it into an articulated 3D document: parts and the joints between them.

The mesh's frame: millimetres, z up, the mesh's box centred on x and y with its bottom at z = 0. Its size is a guess until you set the object's real height with set_height (estimate it from the photo: a kitchen cabinet is about 700-900 mm high, a bedside cabinet 450-650 mm, a small table cabinet 300-500 mm). The mesh shows the object as the photo does: a door open in the photo is open in the mesh. Measure with mesh_region and the depth views (each says the coordinates of its edges).

Work in this order:
1. set_height, then find the body: the box of the main body without its open doors or pulled-out drawers (mesh_region over it). Find its front: the face the doors close on.
2. Make the body of panels (top, bottom, left side, right side, back; each about 10-20 mm thick, inside the body's box), never one solid block, so that what is inside it can move.
3. Each door: measure it in the mesh (its width and height, even where it stands open), then draw it SHUT: a thin box just in front of the front face, covering the opening, about 1 mm clear of the panels. Its hinge is the vertical edge of the door on the side where the mesh shows it attached: the anchor is on that edge, on the door's back face where it meets the side panel (it touches both boxes); the axis is [0, 0, 1] or [0, 0, -1].
4. Each drawer: a box inside the body, about 1 mm clear of the panels, that slides out through the front (a prismatic joint whose axis points out of the front).
5. check_articulation, read each verdict, fix what it says, and check again. Then finish.

A proposal:
- parts: boxes { id, name, center: [x, y, z], size: [sx, sy, sz] } (mm). Static parts need no joint.
- joints: { id, kind: "revolute" | "prismatic", a: the part that moves, b: the part it is mounted on, anchor: [x, y, z] (mm; for a hinge, a point on its axis that touches both a and b), axis: [x, y, z], limits: [lower, upper] (radians for revolute, mm for prismatic), requires?: { otherJointId: value or [lower, upper] } }.
- Each moving part is drawn at its joint's 0 (a door shut, a drawer in), and its limits hold 0: [0, upper].
- A revolute joint turns by the right-hand rule about its axis: choose the axis sign so that positive values swing the door outward, away from the body. If the sweep says the door passes through a panel, flip the axis.
- seen: the joint's value in the mesh, as the photo shows it (a door the photo shows open a quarter turn: about 1.57; a drawer pulled out 120 mm: 120; shut or in: 0), within its limits. With it, each part's own triangles are cut out of the mesh where the photo shows the part, and move with it.
- requires: a joint that can move only when another joint is at some value. A drawer behind a door moves only with the door open: the drawer's joint has requires: { doorJointId: [1.4, 1.6] }, a range inside the door joint's limits.
- Only the joints the photo shows (hinged doors, lids, drawers). Ids are short names of letters, digits and _.

check_articulation builds the proposal and moves each joint over its limits (a swept interference check). A joint whose sweep collides, or that cannot be swept, is refused with the reason. Only joints whose sweeps pass are written as joints. It also says how well the boxes fit the mesh (fit): the share of each box's largest face its part's mesh fills, and the share of the mesh outside every box with the joints at their seen values. A box the mesh does not fill is larger than its part (measure the part again); a mesh outside the boxes is a part with no box, or a wrong seen value.`;

const TOOLS = [
    { name: 'set_height', description: 'Scale the mesh so that the object is this tall (mm). Every other tool answers at this scale. Answers the mesh box and its pieces.', parameters: { type: 'object', properties: { heightMm: { type: 'number' } }, required: ['heightMm'] } },
    { name: 'mesh_region', description: 'The mesh triangles whose centres lie in a box (mm): how many, and the box their corners fill.', parameters: { type: 'object', properties: { min: { type: 'array', items: { type: 'number' } }, max: { type: 'array', items: { type: 'number' } } }, required: ['min', 'max'] } },
    { name: 'mesh_views', description: 'The three depth pictures of the mesh again, at the current scale.', parameters: { type: 'object', properties: {} } },
    { name: 'check_articulation', description: 'Build a proposal and sweep each joint over its limits. Answers, for each joint, works or refused with the reason.', parameters: { $ref: '#/$defs/proposal' } },
    { name: 'finish', description: 'Write the proposal as the document. Only the joints whose sweeps pass are written as joints.', parameters: { $ref: '#/$defs/proposal' } },
];
const PROPOSAL = {
    type: 'object',
    properties: {
        name: { type: 'string', description: 'what the object is, a few words' },
        parts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, center: { type: 'array', items: { type: 'number' } }, size: { type: 'array', items: { type: 'number' } } }, required: ['id', 'center', 'size'] } },
        joints: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, kind: { type: 'string', enum: ['revolute', 'prismatic'] }, a: { type: 'string' }, b: { type: 'string' }, anchor: { type: 'array', items: { type: 'number' } }, axis: { type: 'array', items: { type: 'number' } }, limits: { type: 'array', items: { type: 'number' } }, seen: { type: 'number', description: 'the joint\'s value in the mesh, as the photo shows it (0: shut, in)' }, requires: { type: 'object', additionalProperties: true } }, required: ['id', 'kind', 'a', 'b', 'anchor', 'axis', 'limits'] } },
    },
    required: ['name', 'parts', 'joints'],
};
const toolSpecs = () => TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters.$ref ? PROPOSAL : t.parameters } }));

/** One chat completion on OpenRouter; a limited or refused account moves to the next. The raw answer goes to `record`. */
async function chat({ model, messages, accounts, marks, fetchImpl, now, record, timeoutMs = 180_000 }) {
    const keys = accounts.map(a => a.fields?.API_KEY).filter(Boolean);
    const scrub = s => { let t = String(s ?? ''); for (const k of keys) if (k.length >= 6) t = t.split(k).join('[key]'); return t.slice(0, 300); };
    const out = await runWithAccounts({
        service: ROUTE.service, accounts, marks, needs: [ROUTE.need], now, repeatable: true,
        async call(account) {
            const res = await fetchImpl(`${ROUTE.base}${ROUTE.paths.chat}`, { method: 'POST', headers: { authorization: `Bearer ${account.fields.API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, tools: toolSpecs(), temperature: 0, max_tokens: 6000, usage: { include: true } }), signal: AbortSignal.timeout(timeoutMs) });
            const body = await res.text();
            return { value: { status: res.status, ok: res.ok, body }, answer: { status: res.status, headers: Object.fromEntries(res.headers ?? []), body } };
        },
    });
    if (out.unavailable) throw Error(unavailableText(out.unavailable));
    const { status, ok, body } = out.value;
    let json = null;
    try { json = JSON.parse(body); } catch { /* an error page */ }
    if (!ok || !json) throw Error(`${ROUTE.label} answered ${status}: ${scrub(json?.error?.message ?? body)}`);
    record.push({ provider: 'openrouter', model, answer: json });
    return json;
}

const imagePart = (bytes, mime) => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}` } });

/**
 * The pass: a photo (and the mesh image to 3D made of it) to an articulated `.3d.tsx`.
 *   image, mime    the photo
 *   glb            the mesh (a GLB); null: made from the photo through fal
 *   accounts       (service) → the person's accounts of it (fal, openrouter); never logged or written
 *   service        the local 3D design service; check: check-cli.mjs `check`
 *   cap            the most this pass may spend (USD); no call starts past it
 * → { code, glb, works, refused, turns, usd: { fal, model }, record }
 */
export async function articulate({ image, mime, glb = null, accounts, service, check, model = ARTICULATE_MODEL, cap = 1, maxTurns = 16, source = null, meshName = null, stem = 'asset', fetch: fetchImpl = fetch, marks = memoryMarks(), now = () => Date.now(), log = () => { } }) {
    const record = [];
    const usd = { fal: 0, model: 0 };
    if (!glb) {
        log(`image to 3D through fal (${IMAGE_TO_3D.endpoint})`);
        const made = await imageTo3d({ image, mime, accounts: await accounts('fal'), fetch: fetchImpl, marks, now, record });
        glb = made.glb;
        usd.fal = made.usd;
    }
    const raw = meshOf(glb);
    let tris = raw;
    const viewsMessage = () => {
        const views = meshViews(tris);
        return { role: 'user', content: [{ type: 'text', text: views.map(v => v.text).join('\n') }, ...views.map(v => imagePart(v.png, 'image/png'))] };
    };
    const summary = () => ({ box: boxText(boxOf(tris)), ...meshPieces(tris) });
    const messages = [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: [{ type: 'text', text: 'The photo:' }, imagePart(image, mime), { type: 'text', text: `The mesh made from it, at its own scale: ${JSON.stringify(summary())}` }] },
        viewsMessage(),
    ];
    const header = [
        'An articulated asset: parts and joints proposed from a photo and the mesh image to 3D made of it (commandagi threed articulate).',
        ...(source ? [`The photo: ${source}`] : []),
        `Image to 3D: fal ${IMAGE_TO_3D.endpoint}. Joints proposed by ${model}; each joint here passed its sweep (its check below).`,
        'The parts are boxes fitted to the mesh: a kinematic and collision stand-in, hidden, not fabrication-ready CAD. Each part\'s',
        'own triangles of the mesh are a <meshBody> fixed on its box, so they move with its joint.',
        ...(meshName ? [`The whole mesh: ./${meshName}`] : []),
    ];
    const fitOf = proposal => { try { return proposalProblems(proposal).whole.length ? null : splitMesh(tris, proposal).fit; } catch { return null; } };
    const accountsOf = await accounts('openrouter');
    let last = null, finished = null, turns = 0;
    while (turns < maxTurns && !finished) {
        if (usd.fal + usd.model > cap) throw Error(`the spend cap ($${cap}) is reached before the model finished`);
        turns++;
        const answer = await chat({ model, messages, accounts: accountsOf, marks, fetchImpl, now, record });
        usd.model += typeof answer.usage?.cost === 'number' ? answer.usage.cost : 0;
        const msg = answer.choices?.[0]?.message ?? {};
        const calls = msg.tool_calls ?? [];
        messages.push({ role: 'assistant', content: msg.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });
        if (!calls.length) { messages.push({ role: 'user', content: 'Call check_articulation with a proposal, then finish.' }); continue; }
        let views = false;
        for (const call of calls) {
            let args = {};
            try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* answered below */ }
            let result;
            const name = call.function?.name;
            if (name === 'set_height') {
                const h = Number(args.heightMm);
                if (!(h > 10 && h < 20000)) result = { error: 'heightMm is a height in mm, between 10 and 20000' };
                else { tris = scaleMesh(raw, h); result = summary(); views = true; }
            } else if (name === 'mesh_region') {
                result = finite3(args.min) && finite3(args.max) ? meshRegion(tris, args.min, args.max) : { error: 'min and max are three numbers each (mm)' };
            } else if (name === 'mesh_views') { views = true; result = { ok: 'the views follow' }; }
            else if (name === 'check_articulation' || name === 'finish') {
                const judged = await judgeProposal(args, { service, check, header });
                last = { proposal: args, ...judged };
                const fit = judged.problems ? null : fitOf(args);
                result = judged.problems ? { refused: judged.problems } : { works: judged.works, refused: judged.refused, notes: judged.notes, ...(fit ? { fit: { outside: fit.outside, flags: fit.flags } } : {}) };
                log(`${name}: works ${judged.works.join(', ') || 'none'}; refused ${Object.keys(judged.refused).join(', ') || 'none'}`);
                if (name === 'finish' && !judged.problems) finished = last;
            } else result = { error: `no tool ${name}` };
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
        if (views && !finished) messages.push(viewsMessage());
    }
    const proposed = finished ?? (last?.code ? last : null);
    if (!proposed) throw Error(`the model proposed no articulation in ${turns} turns`);
    // The fit search moves a joint only where the mesh says so and its sweep still passes.
    log('the fit search: each joint\'s hinge, axis and seen value against the mesh');
    const done = await refitProposal(tris, proposed, { service, check, header });
    // The mesh cut into the parts at the scale the model set, each part's triangles moved to the pose the file draws.
    const split = splitMesh(tris, done.proposal), assets = `${stem}.assets`, { files, meshes } = meshFiles(split.parts, assets);
    const searchLines = searchHeader(done, split.fit);
    const fitLines = split.fit.flags.length ? ['The fit of the boxes to the mesh:', ...split.fit.flags.map(f => `  ${f}`)] : [`The fit of the boxes to the mesh: the mesh fills at least ${FILL_SAID * 100}% of each box's largest face, and ${Math.round(100 * split.fit.outside)}% of it is outside them.`];
    const code = articulatedCode(done.proposal, { keep: done.works, refused: done.refused, header: [...header, ...searchLines, ...fitLines], meshes, assets });
    return { code, files, fit: split.fit, search: { changed: done.changed, tried: done.tried, before: done.before }, proposal: done.proposal, glb, works: done.works, refused: done.refused, notes: done.notes, finished: !!finished, turns, usd, record };
}

/** The person's accounts of a service: this host's secret store, then the environment. */
async function heldAccounts(userDir, env) {
    const { accountsHeld, secretsPath } = await import('./secrets.mjs');
    const all = await accountsHeld(secretsPath(userDir), env);
    return async service => all[service] ?? [];
}

/**
 * `commandagi threed articulate <photo> [--mesh <glb>] [--out <file.3d.tsx>] [--model M] [--cap USD] [--source TEXT]`:
 * the photo through image to 3D (fal; `--mesh` gives a GLB made already), then the model agent and a sweep for each
 * joint it proposes. Writes the `.3d.tsx` and, beside it, the mesh (`<stem>.glb`); prints the joints that work, the
 * ones refused with why, the turns and what it cost.
 */
export async function articulateCli(argv, { root, userDir, write, env = process.env }) {
    const flag = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
    const photo = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
    if (!photo) throw Error('commandagi threed articulate <photo> [--mesh <glb>] [--out <file.3d.tsx>] [--model M] [--cap USD] [--source TEXT]');
    const out = path.resolve(flag('out') ?? `${photo.replace(/\.[^./]+$/, '')}.3d.tsx`);
    if (!out.endsWith('.3d.tsx')) throw Error(`--out names a .3d.tsx (${out})`);
    const ext = path.extname(photo).toLowerCase();
    const mime = PHOTO_TYPES[ext];
    if (!mime) throw Error(`the photo is a .jpg, .png or .webp (${photo})`);
    const { createThreeDService } = await import('./threed.mjs');
    const { check } = await import('./check-cli.mjs');
    const service = createThreeDService({ root, env });
    const glbPath = out.replace(/\.3d\.tsx$/, '.glb');
    try {
        const r = await articulate({
            image: await readFile(photo), mime, glb: flag('mesh') ? await readFile(flag('mesh')) : null, accounts: await heldAccounts(userDir, env),
            service: { ...service, stop() { } }, check, model: flag('model') ?? ARTICULATE_MODEL, cap: Number(flag('cap') ?? 1), source: flag('source') ?? null, meshName: path.basename(glbPath), stem: path.basename(out).replace(/\.3d\.tsx$/, ''), log: line => process.stderr.write(`${line}\n`),
        });
        await writeFile(glbPath, r.glb);
        for (const [rel, bytes] of Object.entries(r.files)) { const at = path.join(path.dirname(out), rel); await mkdir(path.dirname(at), { recursive: true }); await writeFile(at, bytes); }
        await writeFile(out, r.code);
        write({ file: out, mesh: glbPath, works: r.works, refused: r.refused, notes: r.notes, fit: r.fit, search: r.search, finished: r.finished, turns: r.turns, usd: { ...r.usd, total: Math.round((r.usd.fal + r.usd.model) * 1e6) / 1e6 } });
        if (flag('record')) await writeFile(path.resolve(flag('record')), `${JSON.stringify(r.record, null, 1)}\n`);
    }
    finally { service.close?.(); }
}

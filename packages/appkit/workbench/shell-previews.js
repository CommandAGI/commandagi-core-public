/**
 * The shell's own views draw the files they open (docs/suggestions.md § previews), registered with previews.js when
 * this module is imported (by the shell, and by the hosted renderer's page):
 *
 *   world.tsx             its model (the `.3d.tsx` it names, as the 3D app's preview draws it) and its units placed on
 *                         its floor (the world view's layout: models.js placedModels)
 *   definition.tsx        its model, or its layout proxy (the devices app's tile)
 *   <name>.dashboard.tsx  its panes as a wireframe from its split tree, each pane drawn by its kind, `values` filled
 *   run.json              its world at `at` (the end without it), its model's linked parts posed then (pose.js
 *                         modelPose: a part in an unknown state where the model draws it, greyed), each moving
 *                         unit's swept path from the start to
 *                         then, from its records streams and its frames streams alike; a run that names `proposal`
 *                         also draws its sketch's path, dashed, under it (proposals.js alignedPaths: by unit and
 *                         channel, the path that ran only where its state is known)
 *   <name>.task.tsx       its sketch's picture (a proposal's), else nothing (the tile keeps its glyph)
 *   text and code         its first lines, `{ text }` (asked last: an editor that draws a kind wins)
 *
 * Code files declare their documents (editors/declared.js). Pictures take the shell's colours (ctx.color, ctx.rgb).
 */
import { registerPreview } from './previews.js';
import { declaredDocument } from './editors/declared.js';
import { editorsFor } from './editors/registry.js';
import { loadAppIndex } from './apps.js';
import { appLabel } from './i18n.js';
import { iconMarkup } from './icons.js';
import { readWorld, worldModelAddress } from '../../domain/world/worlds.js';
import { readDevice, placedModels, makeModel, placeholderSize, modelAddress, isDocumentModel, PROXY } from '../../domain/world/models.js';
import { parseGLB } from '../../domain/world/geometry.js';
import { channelsOf, parseRecords, streamId, validateRun } from '../../domain/world/streams.js';
import { mergeStrands, strandOf } from '../../domain/world/sync.js';
import { decodeFrames, framesAsRecords } from '../../domain/world/bytes.js';
import { unitPose, sweptPath, pathMarkers, modelChannels, checkModelLinks, modelPose, poseModel, unknownMarkers, glowLamps } from '../../domain/world/pose.js';
import { alignedPaths, knownBetween } from '../../domain/world/proposals.js';
import { validateDashboard, resolveParams, instantiate } from '../../domain/world/dashboards.js';
import { layout } from '../../domain/world/panes.js';
import { resolveRef } from '../../domain/world/addresses.js';
import { looksText } from '../../domain/world/editors.js';

const RUN = /(?:^|\/)run\.json$/;
const decode = b => new TextDecoder().decode(b);
const nameOfFile = path => String(path).split('/').pop();

/** A definition read from its file at `addr`, or null. */
async function definitionAt(addr, ctx) {
    const file = await ctx.read(addr);
    if (!file)
        return null;
    try {
        return readDevice(await declaredDocument(file.name, file.bytes), addr);
    }
    catch {
        return null;
    }
}
/** The centre of each named mesh of a model, in its frame: where a linked node is (pose.js movingPoint). */
function centroidsOf(meshes) {
    const out = new Map();
    for (const m of meshes ?? []) {
        const P = m.positions;
        if (!m.name || !P?.length)
            continue;
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i + 2 < P.length; i += 3)
            for (let a = 0; a < 3; a++) {
                lo[a] = Math.min(lo[a], P[i + a]);
                hi[a] = Math.max(hi[a], P[i + a]);
            }
        out.set(m.name, lo.map((v, a) => (v + hi[a]) / 2));
    }
    return out;
}
/**
 * What a world needs to be drawn: its definitions by address (a unit whose definition does not read is the layout
 * proxy, as in the world view), each real model's meshes, the centres of its linked nodes, and the world's own model
 * (the `.3d.tsx` it names) as meshes in the world's frame.
 */
async function worldParts(world, ctx) {
    const defs = { [PROXY]: { id: PROXY, address: PROXY, name: 'proxy', fidelity: 'layout-proxy', status: 'proxy' } }, assets = new Map(), centroids = new Map();
    for (const addr of new Set(world.units.map(u => u.deviceAddress))) {
        const def = await definitionAt(addr, ctx);
        if (!def)
            continue;
        defs[addr] = def;
        const meshes = await modelMeshes(def, ctx);
        if (meshes) {
            assets.set(addr, meshes);
            centroids.set(addr, centroidsOf(meshes));
        }
    }
    const units = world.units.map(u => ({ ...u, device: defs[u.deviceAddress] ? u.deviceAddress : PROXY, deviceAddress: defs[u.deviceAddress] ? u.deviceAddress : PROXY }));
    // A group's box (a shelf, a bench) is drawn as the layout proxy draws anything without a model of its own.
    const groups = (world.groups ?? []).filter(g => g.size_mm).map(g => ({ ...g, position: g.position ?? [0, 0, 0], rotation: g.rotation ?? 0, device: PROXY, deviceAddress: PROXY }));
    // The 3D app's preview draws the model; one it cannot draw (no 3D service for its solids) leaves the units alone.
    const at = worldModelAddress(world), drawn = at ? await ctx.model(at) : null;
    return { defs, assets, centroids, units, groups, model: drawn?.meshes ?? [], joints: drawn?.joints ?? [] };
}
const meshesOf = ({ defs, assets, units, groups = [], model }, poses = new Map()) => [...model, ...placedModels(groups, { devices: defs }), ...placedModels(units, { devices: defs, assets, poses })];
/** A unit's channels as its definition and its own tuning declare them, or null (channelsOf). */
const unitChannels = parts => uid => {
    const unit = parts.units.find(u => u.uid === uid);
    try {
        return unit ? channelsOf(parts.defs[unit.deviceAddress], unit) : null;
    }
    catch {
        return null;
    }
};
/**
 * The units and channels whose records move the world's model (its `links`), in movers' shape; none when the model has
 * no links, is not drawn, or its links do not hold against the definitions and the model's parts.
 */
function modelMovers(world, parts) {
    if (!world.links || !parts.model.length || checkModelLinks(world.links, parts.units, unitChannels(parts), new Set(parts.model.map(m => m.name).filter(Boolean)), { joints: parts.joints }).length)
        return [];
    const of = unitChannels(parts);
    return modelChannels(world.links).map(({ unit, channel }) => ({ unit: parts.units.find(u => u.uid === unit), channels: of(unit).filter(c => c.id === channel) }));
}
/** Where the world's own view looks from (its `view.camera`), for a picture of it. */
const cameraOf = world => {
    const c = world.view?.camera ?? {};
    return { ...(Number.isFinite(c.yaw) ? { yaw: c.yaw } : {}), ...(Number.isFinite(c.pitch) ? { pitch: c.pitch } : {}) };
};
/** A path bar's thickness: thin beside the units, never invisible. */
function barWidth(meshes) {
    let lo = Infinity, hi = -Infinity;
    for (const m of meshes)
        for (let i = 0; i < m.positions.length; i += 30) {
            lo = Math.min(lo, m.positions[i], m.positions[i + 1]);
            hi = Math.max(hi, m.positions[i], m.positions[i + 1]);
        }
    return Number.isFinite(hi - lo) ? Math.max(2, (hi - lo) * .01) : 6;
}

registerPreview({
    id: 'world',
    async draw(file, ctx) {
        const world = readWorld(await declaredDocument(file.name, file.bytes), file.address);
        // Nothing placed and no model: nothing to draw (shoot gives null).
        return ctx.shoot(meshesOf(await worldParts(world, ctx)), cameraOf(world));
    }
});

registerPreview({
    id: 'definition',
    async draw(file, ctx) {
        const def = readDevice(await declaredDocument(file.name, file.bytes), file.address);
        const meshes = await modelMeshes(def, ctx);
        return ctx.shoot(meshes?.length ? meshes : makeModel(placeholderSize(def)));
    }
});

/** A definition's model as meshes (its .glb, or its 3D document built by that document's preview), or null: an
 * unreadable model draws the proxy, as the world view does. */
async function modelMeshes(def, ctx) {
    if (def.fidelity === 'layout-proxy' || !def.model?.file)
        return null;
    if (isDocumentModel(def))
        return await ctx.meshes(modelAddress(def));
    const glb = await ctx.read(modelAddress(def));
    try {
        return glb ? parseGLB(glb.bytes) : null;
    }
    catch {
        return null;
    }
}

/**
 * The units whose streams can move something, each with the channels a pose reads (pose.js): a channel with a tool or
 * a chain, a channel one of the definition's links binds, the channel of its root.
 */
function movers(parts) {
    const out = [];
    for (const unit of parts.units) {
        const def = parts.defs[unit.deviceAddress];
        let channels;
        try {
            channels = channelsOf(def, unit);
        }
        catch {
            continue;
        }
        const bound = new Set([...(def.links ?? []).map(l => l.joint?.channel), def.root?.channel].filter(Boolean));
        channels = channels.filter(c => c.tool || c.kinematics || bound.has(c.id));
        if (channels.length)
            out.push({ unit, def, channels, centroids: parts.centroids.get(unit.deviceAddress) ?? null });
    }
    return out;
}
/**
 * One stream of a run as { meta, records }: a records stream's lines, or a frames stream's frames as state records
 * (bytes.js framesAsRecords: `data.bin` by the encoding its stream.json declares). `folders` are the names under the
 * run's streams/: the stream is every strand `<uid>.<channel>@<replica>` among them, merged into one order (sync.js
 * mergeStrands). Null when the run has no such stream or its bytes are a raw capture (no values and no timing inside:
 * nothing to pose).
 */
async function streamAt(runAddress, run, uid, channel, ctx, folders) {
    const name = streamId(uid, channel), strands = [];
    for (const folder of folders.filter(f => strandOf(f)?.stream === name)) {
        const at = file => ctx.read(resolveRef(runAddress, `streams/${folder}/${file}`));
        try {
            const file = await at('stream.json'), meta = file ? JSON.parse(decode(file.bytes)) : null;
            if (meta?.medium === 'records') {
                const r = await at('records.jsonl');
                strands.push({ dir: folder, meta, records: r ? parseRecords(decode(r.bytes)).records : [] });
            }
            else if (meta?.medium === 'bytes' && meta.encoding?.type === 'frames') {
                const d = await at('data.bin');
                strands.push({ dir: folder, meta, records: d ? framesAsRecords(decodeFrames(meta.encoding, d.bytes), meta.started, run.simulator ? 'sim' : 'device') : [] });
            }
        }
        catch { /* a strand that does not read moves nothing */ }
    }
    const merged = mergeStrands(strands)[0];
    return merged ? { meta: merged.meta, records: merged.records } : null;
}
/** A run's streams of `units`, in the shape proposals.js reads a run: { run, streams: [{ meta, records }] }. */
async function runData(address, run, units, ctx) {
    const streams = [], folders = ((await ctx.list?.(resolveRef(address, 'streams'))) ?? []).filter(e => e.kind === 'directory').map(e => e.name);
    for (const x of units)
        for (const c of x.channels) {
            const s = await streamAt(address, run, x.unit.uid, c.id, ctx, folders);
            if (s)
                streams.push(s);
        }
    return { run, streams };
}
/** A run's span in ms: to its `ended`, else to its last record. */
function spanOf({ run, streams }) {
    const start = Date.parse(run.started);
    return [start, run.ended ? Date.parse(run.ended) : Math.max(start, ...streams.map(s => s.records.length ? Date.parse(s.records.at(-1).t) : start))];
}
/** A unit's records in a run, by channel id (what pose.js reads). */
const recordsIn = (data, uid) => id => data.streams.find(s => s.meta.unit === uid && s.meta.channel === id)?.records ?? null;
/** A unit's swept path from `from` to `to` in the records of `data`, as stretches of points in the world. */
const pathOf = (x, data, from, to) => sweptPath(x.unit, x.channels, recordsIn(data, x.unit.uid), from, to, { links: x.def.links ?? null, root: x.def.root ?? null, centroids: x.centroids });

registerPreview({
    id: 'run',
    async draw(file, ctx) {
        const run = validateRun(JSON.parse(decode(file.bytes)));
        // The file the run is of: a run of a world poses its units; a run of another file (or of nothing) draws none here.
        if (!run.of)
            return null;
        const ofAddress = resolveRef(file.address, run.of), wf = await ctx.read(ofAddress);
        if (!wf)
            return null;
        let world;
        try {
            world = readWorld(await declaredDocument(wf.name, wf.bytes), ofAddress);
        }
        catch {
            return null;
        }
        const parts = await worldParts(world, ctx), units = movers(parts), bound = modelMovers(world, parts);
        const actual = await runData(file.address, run, units, ctx), driving = bound.length ? await runData(file.address, run, bound, ctx) : null;
        const [start, end] = spanOf({ run, streams: [...actual.streams, ...(driving?.streams ?? [])] });
        const to = Number.isFinite(ctx.at) ? Math.min(end, start + ctx.at) : end;
        // The world at that moment: each unit posed from its streams (an unknown state poses nothing).
        const poses = new Map();
        for (const x of units) {
            const p = unitPose(x.unit, x.channels, recordsIn(actual, x.unit.uid), to, x.def);
            if (p.nodes?.posed.length || p.nodes?.spun.length || p.root)
                poses.set(x.unit.uid, { nodes: p.nodes?.nodes ?? null, root: p.root });
        }
        // The world's model at that moment, by the same code as the world view (an unknown state is greyed, not guessed).
        const model = driving ? poseModel(parts.model, modelPose(world.links, unitChannels(parts), (uid, id) => recordsIn(driving, uid)(id), to, { units: world.units, joints: parts.joints }), { unknownColor: ctx.rgb('text-4') }) : parts.model;
        const meshes = meshesOf({ ...parts, model }, poses);
        if (!meshes.length)
            return null;
        // A part in an unknown state is framed, not only greyed.
        const width = barWidth(meshes), overlay = [...unknownMarkers(model, { color: ctx.rgb('text-2') })];
        // A proposal's sketch (docs/suggestions.md § proposals), set beside this run by the one alignment
        // (proposals.js): by unit and channel. Its whole path is dashed and wider, drawn on this world's units, under
        // the path that ran (dashes beside the line where the two agree, alone where they part).
        const sketch = await sketchOf(file, run, units, ctx), pairs = sketch ? alignedPaths(sketch, actual) : [];
        for (const x of units.filter(x => pairs.some(p => p.unit === x.unit.uid)))
            overlay.push(...pathMarkers(pathOf(x, sketch, ...spanOf(sketch)), x.unit.uid, { width: width * 1.8, color: ctx.rgb('text-2'), dash: width * 4 }));
        // Beside a sketch the path that ran is drawn only where the alignment says its state is known: an unknown
        // stretch is never a line that could read as agreement.
        for (const x of units)
            overlay.push(...pathMarkers(knownBetween(pairs, x.unit.uid, start, to).flatMap(([a, b]) => pathOf(x, actual, a, b)), x.unit.uid, { width, color: ctx.rgb('brand') }));
        // What glows from the run's records lights what stands near it, the world's model too.
        return ctx.shoot(meshes, { ...cameraOf(world), overlay, lamps: glowLamps(meshes) });
    }
});
/**
 * The sketch run of the proposal a run names (run.json `proposal`: a ref to its .task.tsx), read as its streams of
 * `units` (the units of the run's own world, by uid); or null.
 */
async function sketchOf(file, run, units, ctx) {
    if (typeof run.proposal !== 'string' || !run.proposal)
        return null;
    try {
        const taskAddress = resolveRef(file.address, run.proposal), task = await ctx.read(taskAddress);
        const doc = task ? await declaredDocument(task.name, task.bytes) : null;
        if (typeof doc?.sketch !== 'string' || !RUN.test(doc.sketch))
            return null;
        const at = resolveRef(taskAddress, doc.sketch), sketch = await ctx.read(at);
        return sketch ? await runData(at, validateRun(JSON.parse(decode(sketch.bytes))), units, ctx) : null;
    }
    catch {
        return null;
    }
}

registerPreview({
    id: 'task',
    async draw(file, ctx) {
        const doc = await declaredDocument(file.name, file.bytes);
        return typeof doc?.sketch === 'string' && doc.sketch ? ctx.draw(doc.sketch) : null;
    }
});

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** What a dashboard's pane body shows: a scene (a world), lines (text, a terminal), a grid (a table), a chart, or its glyph. */
function bodyOf(pane, editor) {
    if (pane.kind === 'world' || pane.kind === 'simulator')
        return 'scene';
    if (pane.kind === 'terminal')
        return 'lines';
    if (pane.kind !== 'files')
        return 'glyph';
    const view = typeof pane.view?.view === 'string' ? pane.view.view : '';
    if (/chart|tape|book|plot/.test(view) || ['chart', 'market', 'stream'].includes(editor?.id))
        return 'chart';
    if (['table', 'sheets', 'datasets', 'databases'].includes(editor?.id) || /table|positions|executions/.test(view))
        return 'grid';
    if (['text', 'doc', 'docs'].includes(editor?.id))
        return 'lines';
    return 'glyph';
}
/** One pane of a dashboard's wireframe, in the box (x, y, w, h). */
function paneSvg(pane, { x, y, w, h }, look) {
    const pad = 3, r = 5, X = x + pad, Y = y + pad, W = Math.max(0, w - 2 * pad), H = Math.max(0, h - 2 * pad);
    if (pane.kind === 'empty')
        return `<rect x="${X}" y="${Y}" width="${W}" height="${H}" rx="${r}" fill="none" stroke="${look.line}" stroke-dasharray="3 3"/>`;
    const file = typeof pane.selected === 'string' && pane.selected ? pane.selected : null;
    const editor = pane.kind === 'files' && file ? editorsFor(file)[0] ?? null : null;
    const app = look.apps.find(a => a.name === pane.kind);
    const icon = pane.kind === 'files' ? editor?.icon ?? 'file' : pane.kind === 'world' ? 'box' : pane.kind === 'simulator' ? 'play' : pane.kind === 'devices' ? 'cpu' : pane.kind === 'terminal' ? 'terminal' : app?.icon ?? 'layers';
    const label = pane.title ?? (pane.kind === 'files' ? (file ? nameOfFile(file) : pane.path || '~') : pane.kind === 'world' && typeof pane.world === 'string' ? pane.world.split('/').slice(-2, -1)[0] ?? pane.world : appLabel(pane.kind, app?.label ?? pane.kind));
    const head = Math.min(16, Math.max(10, H * .22)), body = bodyOf(pane, editor), bx = X + 6, by = Y + head + 4, bw = Math.max(0, W - 12), bh = Math.max(0, H - head - 10);
    const out = [`<rect x="${X}" y="${Y}" width="${W}" height="${H}" rx="${r}" fill="${look.pane}" stroke="${look.line}"/>`];
    const glyph = (cx, cy, size, color) => `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})" fill="none" stroke="${color}" stroke-width="${1.5 * 24 / size}" stroke-linecap="round" stroke-linejoin="round">${iconMarkup(icon)}</g>`;
    if (W > 40 && head >= 10) {
        const g = head * .62;
        out.push(glyph(X + 4 + g / 2, Y + head / 2 + 1, g, look.ink3));
        out.push(`<text x="${X + 8 + g}" y="${Y + head / 2 + 1}" dominant-baseline="middle" font-family="${esc(look.font)}" font-size="${Math.min(9, head * .6)}" fill="${look.ink2}">${esc(label.length > W / 5.5 ? label.slice(0, Math.max(1, Math.floor(W / 5.5) - 1)) + '…' : label)}</text>`);
    }
    if (bw < 8 || bh < 8)
        return out.join('');
    if (body === 'scene') {
        const cx = bx + bw / 2, cy = by + bh * .62, s = Math.min(bw, bh * 1.6) * .42;
        out.push(`<path d="M${cx - s} ${cy} L${cx} ${cy - s * .45} L${cx + s} ${cy} L${cx} ${cy + s * .45} Z" fill="none" stroke="${look.line2}"/>`);
        for (const [dx, dy, k] of [[-.35, -.02, .22], [.2, -.1, .3], [.05, .14, .18]]) {
            const bx0 = cx + dx * s, by0 = cy + dy * s, q = k * s;
            out.push(`<path d="M${bx0 - q} ${by0} L${bx0} ${by0 - q * .45} L${bx0 + q} ${by0} L${bx0} ${by0 + q * .45} Z M${bx0 - q} ${by0} v${-q * .9} L${bx0} ${by0 - q * 1.35} L${bx0 + q} ${by0 - q * .9} v${q * .9} M${bx0} ${by0 + q * .45} v${-q * .9} L${bx0 - q} ${by0 - q * .9} M${bx0} ${by0 - q * .45} L${bx0 + q} ${by0 - q * .9}" fill="${look.fill}" stroke="${look.ink3}" stroke-width=".8"/>`);
        }
    }
    else if (body === 'chart') {
        const n = 18, pts = Array.from({ length: n }, (_, i) => `${(bx + bw * i / (n - 1)).toFixed(1)},${(by + bh * (.55 - .35 * Math.sin(i * .9 + label.length) * Math.cos(i * .31))).toFixed(1)}`);
        out.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${look.accent}" stroke-width="1.2"/>`, `<line x1="${bx}" y1="${by + bh}" x2="${bx + bw}" y2="${by + bh}" stroke="${look.line2}"/>`);
    }
    else if (body === 'grid') {
        const rows = Math.max(2, Math.min(8, Math.floor(bh / 8))), cols = Math.max(2, Math.min(5, Math.floor(bw / 24)));
        for (let i = 0; i <= rows; i++)
            out.push(`<line x1="${bx}" y1="${(by + bh * i / rows).toFixed(1)}" x2="${bx + bw}" y2="${(by + bh * i / rows).toFixed(1)}" stroke="${look.line2}" stroke-width=".7"/>`);
        for (let j = 1; j < cols; j++)
            out.push(`<line x1="${(bx + bw * j / cols).toFixed(1)}" y1="${by}" x2="${(bx + bw * j / cols).toFixed(1)}" y2="${by + bh}" stroke="${look.line2}" stroke-width=".7"/>`);
    }
    else if (body === 'lines') {
        const rows = Math.max(1, Math.min(9, Math.floor(bh / 7)));
        for (let i = 0; i < rows; i++) {
            const len = bw * (.45 + .5 * Math.abs(Math.sin(i * 1.7 + label.length)));
            out.push(`<line x1="${bx}" y1="${(by + 3 + i * 7).toFixed(1)}" x2="${(bx + len).toFixed(1)}" y2="${(by + 3 + i * 7).toFixed(1)}" stroke="${look.ink4}" stroke-width="2" stroke-linecap="round"/>`);
        }
    }
    else
        out.push(glyph(bx + bw / 2, by + bh / 2, Math.min(bw, bh) * .5, look.ink3));
    return out.join('');
}

registerPreview({
    id: 'dashboard',
    async draw(file, ctx) {
        const d = validateDashboard(await declaredDocument(file.name, file.bytes));
        const shown = instantiate(d, resolveParams(d, ctx.values ?? {}, {}).values);
        const W = ctx.width, H = ctx.height, apps = (await loadAppIndex().catch(() => ({ apps: [] }))).apps;
        const look = {
            apps, back: ctx.color('bg-1'), pane: ctx.color('bg-2'), fill: ctx.color('bg-3'), line: ctx.color('border-2'), line2: ctx.color('border-2'),
            ink2: ctx.color('text-2'), ink3: ctx.color('text-3'), ink4: ctx.color('text-4'), accent: ctx.color('brand'),
            font: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
        };
        const m = 4, { panes } = layout(shown.layout, { left: m, top: m, width: W - 2 * m, height: H - 2 * m });
        const body = panes.map(p => paneSvg(shown.panes[p.paneId] ?? { kind: 'empty' }, { x: p.rect.left, y: p.rect.top, w: p.rect.width, h: p.rect.height }, look)).join('');
        return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${look.back}"/>${body}</svg>`;
    }
});

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif' };
/**
 * A site (its folder's site.json): its front page, the index.html beside it, drawn from the site's own files with the
 * stylesheets it links and its first images (picture.js sitePage). A site template's tile shows it (docs/home.md §
 * suggestions). A folder with no index.html keeps its glyph.
 */
registerPreview({
    id: 'site',
    async draw(file, ctx) {
        const page = await ctx.read('index.html');
        if (!page?.bytes?.byteLength)
            return null;
        const html = decode(page.bytes);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const local = v => !!v && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(v);
        const sheets = [...doc.querySelectorAll('link[rel~=stylesheet][href]')].map(l => l.getAttribute('href')).filter(local).slice(0, 4);
        const css = (await Promise.all(sheets.map(async ref => { const f = await ctx.read(ref); return f?.bytes ? decode(f.bytes) : ''; }))).join('\n');
        const { sitePage, dataUrl } = await import('./picture.js');
        const images = new Map();
        for (const src of [...new Set([...doc.querySelectorAll('img[src]')].map(i => i.getAttribute('src')).filter(local))].slice(0, 6)) {
            const type = IMAGE_TYPES[src.split('.').pop().toLowerCase()], f = type ? await ctx.read(src) : null;
            if (f?.bytes && f.bytes.byteLength <= 512 * 1024)
                images.set(src, await dataUrl(f.bytes, type));
        }
        return sitePage(html, { css, images, width: ctx.width, height: ctx.height });
    }
});
/**
 * An RTF document: its page, drawn by the same function the Drive draws it with and no browser (`plainPicture`), so
 * the tile in a pane and the tile of a hosted Drive show one picture. A file that is not an RTF document keeps its
 * glyph.
 */
registerPreview({
    id: 'rtf',
    async draw(file, ctx) {
        const { plainPicture } = await import('./plain-pictures.js');
        const svg = plainPicture(file.address ?? file.name, { text: decode(file.bytes.slice(0, 256 * 1024)), theme: ctx.theme, width: ctx.width, height: ctx.height });
        return svg ? new Blob([svg], { type: 'image/svg+xml' }) : null;
    }
});
// Plain text and code: the first lines, drawn by the tile as live text. Last: any editor that draws a kind wins.
const LINES = 14, CHARS = 640;
registerPreview({
    id: 'text',
    async draw(file) {
        if (!file.bytes?.byteLength || !looksText(file.bytes))
            return null;
        const text = decode(file.bytes.slice(0, 16384)).split('\n').slice(0, LINES).join('\n').slice(0, CHARS).trimEnd();
        return text ? { text } : null;
    }
});

/**
 * The screen overlay as code (docs/computer-use.md § the overlay). An agent draws on the person's screen by declaring
 * a drawing: the op graph a `<drawing>` of the SDK declares (`sdk/typescript` commandagi/design twod.ts, a
 * `.draw.tsx`; the draw editor's own node types). The overlay renders that graph. It renders no pixels it was handed:
 * an image or a raster layer in the graph is first turned into drawing nodes (vectorizeBitmaps: rectangles of its
 * colours), so what reaches the screen is always shapes, paths and text.
 *
 * Pure. What it reads of the graph:
 *   composite { background?, layers.N }       group { children.N, opacity?, visible? }
 *   rect { x, y, w, h, rx?, fill, strokeColor?, strokeWidth?, rotation? }   (rotation in radians, about the centre)
 *   ellipse { cx, cy, rx, ry, fill }          polygon { sides, radius, cx, cy, fill }
 *   path { subpaths, fill?, strokeColor, strokeWidth }                      (subpaths: { start, segs[{ c1?, c2?, to }], closed? })
 *   text { text, x, y, family?, size, fill, align? }                         (y is the top of the text)
 *   brush-stroke { points [{ x, y }], color, width, opacity? }
 *   transform { in, x, y, rotation, scaleX, scaleY }   stroke { in, strokeColor, strokeWidth }   fill { in, fill }
 * Anything else is refused by name. Coordinates are the drawing's: its width × height is mapped onto the frame the
 * agent sees, which the host maps onto the screen (./screen-frames.js).
 */
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
export const MAX_NODES = 2000;
export const MAX_TEXT = 500;
export const SHAPES = Object.freeze(['rect', 'ellipse', 'polygon', 'path', 'text', 'brush-stroke']);
export const MODIFIERS = Object.freeze(['transform', 'stroke', 'fill']);
export const BITMAPS = Object.freeze(['image', 'raster-layer']);

const isWire = v => v && typeof v === 'object' && v.wire && typeof v.wire.node === 'string';
/** The nodes a port set (`layers.1 … layers.N`) wires in, in order. */
function channel(inputs, set) {
    return Object.keys(inputs ?? {})
        .filter(k => k.startsWith(`${set}.`) && /^\d+$/.test(k.slice(set.length + 1)))
        .sort((a, b) => Number(a.slice(set.length + 1)) - Number(b.slice(set.length + 1)))
        .map(k => inputs[k])
        .filter(isWire)
        .map(w => w.wire.node);
}
/** The graph's root: its one output, a composite. */
function rootOf(graph) {
    if (!graph || typeof graph !== 'object' || !graph.nodes || typeof graph.nodes !== 'object')
        fail('a drawing is an op graph: { nodes, outputs } (a <drawing> evaluated)');
    const ids = Object.keys(graph.nodes);
    if (ids.length > MAX_NODES)
        fail(`a drawing on the screen has at most ${MAX_NODES} nodes, not ${ids.length}`);
    const out = (graph.outputs ?? []).find(id => graph.nodes[id]?.type === 'composite') ?? ids.find(id => graph.nodes[id]?.type === 'composite');
    if (!out)
        fail('a drawing has a composite (its <drawing> root) as its output');
    return out;
}

const num = (v, d, what) => {
    if (v === undefined || v === null)
        return d;
    if (typeof v !== 'number' || !Number.isFinite(v))
        fail(`${what} is a number`);
    return v;
};
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+\s*)?\)|[a-z]{3,20})$/i;
/** A colour as SVG takes it, or 'none' for '' / 'none' / 'transparent'. Anything else is refused (it goes into markup). */
function color(v, d, what) {
    if (v === undefined || v === null)
        return d;
    if (typeof v !== 'string')
        fail(`${what} is a colour`);
    const s = v.trim();
    if (!s || s === 'none' || s === 'transparent')
        return 'none';
    if (!COLOR.test(s))
        fail(`${what}: ${JSON.stringify(v).slice(0, 40)} is not a colour (#rgb, #rrggbbaa, rgb(), rgba() or a name)`);
    return s;
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r3 = n => Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
const deg = rad => r3(rad * 180 / Math.PI);

function pathD(subpaths, what) {
    if (!Array.isArray(subpaths))
        fail(`${what} subpaths is a list`);
    const p = (q, w) => {
        if (!q || typeof q.x !== 'number' || typeof q.y !== 'number' || !Number.isFinite(q.x) || !Number.isFinite(q.y))
            fail(`${what}: ${w} is a point { x, y }`);
        return `${r3(q.x)} ${r3(q.y)}`;
    };
    return subpaths.map((s, i) => [`M ${p(s?.start, `subpath ${i} start`)}`, ...(s.segs ?? []).map((g, j) => g.c1 && g.c2 ? `C ${p(g.c1, 'c1')} ${p(g.c2, 'c2')} ${p(g.to, `segment ${j}`)}` : g.c1 ? `Q ${p(g.c1, 'c1')} ${p(g.to, `segment ${j}`)}` : `L ${p(g.to, `segment ${j}`)}`), ...(s.closed ? ['Z'] : [])].join(' ')).join(' ');
}

/** One node as SVG markup. `ctx` carries what a stroke or fill modifier sets for the shapes under it. */
function nodeSvg(graph, id, ctx, seen) {
    if (seen.has(id))
        fail(`node ${id} is reached twice (a drawing is a tree)`);
    seen.add(id);
    const node = graph.nodes[id];
    if (!node)
        fail(`a wire names node ${id}, which the graph does not have`);
    if (node.disabled)
        return '';
    const a = node.inputs ?? {}, t = node.type, what = `${t} ${id}`;
    const fillOf = d => ctx.fill ?? color(a.fill, d, `${what} fill`);
    const strokeAttrs = (c, w) => {
        const sc = ctx.stroke ?? color(c, 'none', `${what} strokeColor`), sw = ctx.strokeWidth ?? num(w, sc === 'none' ? 0 : 1, `${what} strokeWidth`);
        return sc === 'none' || !sw ? '' : ` stroke="${esc(sc)}" stroke-width="${r3(sw)}" stroke-linejoin="round" stroke-linecap="round"`;
    };
    switch (t) {
        case 'group': {
            if (a.visible === false)
                return '';
            const op = num(a.opacity, 1, `${what} opacity`);
            return `<g${op < 1 ? ` opacity="${r3(Math.max(0, op))}"` : ''}>${channel(a, 'children').map(c => nodeSvg(graph, c, ctx, seen)).join('')}</g>`;
        }
        case 'rect': {
            const x = num(a.x, 0, `${what} x`), y = num(a.y, 0, `${what} y`), w = num(a.w, 200, `${what} w`), h = num(a.h, 120, `${what} h`), rot = num(a.rotation, 0, `${what} rotation`);
            const rx = num(a.rx, 0, `${what} rx`);
            return `<rect x="${r3(x)}" y="${r3(y)}" width="${r3(Math.max(0, w))}" height="${r3(Math.max(0, h))}"${rx ? ` rx="${r3(rx)}"` : ''} fill="${esc(fillOf('#d4d4d8'))}"${strokeAttrs(a.strokeColor, a.strokeWidth)}${rot ? ` transform="rotate(${deg(rot)} ${r3(x + w / 2)} ${r3(y + h / 2)})"` : ''}/>`;
        }
        case 'ellipse':
            return `<ellipse cx="${r3(num(a.cx, 100, `${what} cx`))}" cy="${r3(num(a.cy, 100, `${what} cy`))}" rx="${r3(Math.max(0, num(a.rx, 100, `${what} rx`)))}" ry="${r3(Math.max(0, num(a.ry, 100, `${what} ry`)))}" fill="${esc(fillOf('#d4d4d8'))}"${strokeAttrs(undefined, undefined)}/>`;
        case 'polygon': {
            const n = num(a.sides, 5, `${what} sides`), r = num(a.radius, 100, `${what} radius`), cx = num(a.cx, 100, `${what} cx`), cy = num(a.cy, 100, `${what} cy`);
            if (!Number.isInteger(n) || n < 3 || n > 512)
                fail(`${what} sides is an integer from 3 to 512`);
            const pts = Array.from({ length: n }, (_, i) => { const th = -Math.PI / 2 + i * 2 * Math.PI / n; return `${r3(cx + r * Math.cos(th))},${r3(cy + r * Math.sin(th))}`; });
            return `<polygon points="${pts.join(' ')}" fill="${esc(fillOf('#d4d4d8'))}"${strokeAttrs(undefined, undefined)}/>`;
        }
        case 'path':
            return `<path d="${esc(pathD(a.subpaths ?? [], what))}" fill="${esc(fillOf('none'))}"${strokeAttrs(a.strokeColor ?? '#111111', a.strokeWidth ?? 2)}/>`;
        case 'text': {
            const s = String(a.text ?? 'Text');
            if (s.length > MAX_TEXT)
                fail(`${what}: at most ${MAX_TEXT} characters of text`);
            const align = { left: 'start', center: 'middle', right: 'end' }[a.align ?? 'left'] ?? fail(`${what} align is left, center or right`);
            const family = String(a.family ?? 'Inter, system-ui, sans-serif').replace(/[^\w ,.-]/g, '');
            // y is the top of the text; the baseline sits 0.8 of the size below it (an alphabetic baseline renders the
            // same in librsvg and in a browser, where dominant-baseline does not).
            const size = num(a.size, 48, `${what} size`);
            return `<text x="${r3(num(a.x, 0, `${what} x`))}" y="${r3(num(a.y, 0, `${what} y`) + size * 0.8)}" font-family="${esc(family)}" font-size="${r3(size)}" text-anchor="${align}" fill="${esc(fillOf('#111111'))}"${strokeAttrs(undefined, undefined)}>${esc(s)}</text>`;
        }
        case 'brush-stroke': {
            const pts = Array.isArray(a.points) ? a.points : fail(`${what} points is a list`);
            const xy = pts.map((p, i) => {
                const [x, y] = Array.isArray(p) ? p : [p?.x, p?.y];
                if (typeof x !== 'number' || typeof y !== 'number')
                    fail(`${what} point ${i} is { x, y }`);
                return `${r3(x)},${r3(y)}`;
            });
            const op = num(a.opacity, 1, `${what} opacity`);
            return `<polyline points="${xy.join(' ')}" fill="none" stroke="${esc(ctx.stroke ?? color(a.color, '#111111', `${what} color`))}" stroke-width="${r3(ctx.strokeWidth ?? num(a.width, 8, `${what} width`))}" stroke-linecap="round" stroke-linejoin="round"${op < 1 ? ` opacity="${r3(op)}"` : ''}/>`;
        }
        case 'transform': {
            const inner = a.in;
            if (!isWire(inner))
                fail(`${what} wraps one node (in)`);
            const tf = `translate(${r3(num(a.x, 0, `${what} x`))} ${r3(num(a.y, 0, `${what} y`))}) rotate(${deg(num(a.rotation, 0, `${what} rotation`))}) scale(${r3(num(a.scaleX, 1, `${what} scaleX`))} ${r3(num(a.scaleY, 1, `${what} scaleY`))})`;
            return `<g transform="${tf}">${nodeSvg(graph, inner.wire.node, ctx, seen)}</g>`;
        }
        case 'stroke': {
            if (!isWire(a.in))
                fail(`${what} wraps one node (in)`);
            return nodeSvg(graph, a.in.wire.node, { ...ctx, stroke: color(a.strokeColor, '#111111', `${what} strokeColor`), strokeWidth: num(a.strokeWidth, 4, `${what} strokeWidth`) }, seen);
        }
        case 'fill': {
            if (!isWire(a.in))
                fail(`${what} wraps one node (in)`);
            return nodeSvg(graph, a.in.wire.node, { ...ctx, fill: color(a.fill, '#3b82f6', `${what} fill`) }, seen);
        }
        default:
            if (BITMAPS.includes(t))
                fail(`${what}: a bitmap reaches the overlay only as drawing nodes (vectorizeBitmaps first)`);
            fail(`${what}: the overlay draws ${[...SHAPES, 'group', ...MODIFIERS].join(', ')}; not ${t}`);
    }
}

/** The drawing's own size: its composite's meta, else the graph's meta, else null (the frame's size is used). */
export function drawingSize(graph) {
    const m = graph?.meta ?? {};
    return typeof m.width === 'number' && typeof m.height === 'number' && m.width > 0 && m.height > 0 ? { width: m.width, height: m.height } : null;
}

/**
 * The drawing as one SVG document of `width` × `height` (the frame the agent sees). The drawing's own coordinate size
 * (its <drawing width height>) is scaled onto it; a drawing with no size is in frame pixels. Throws (422) on a node
 * it does not draw, a colour it cannot write or a graph that is not a tree.
 */
export function drawingToSvg(graph, { width, height }) {
    const root = rootOf(graph), comp = graph.nodes[root], own = drawingSize(graph) ?? { width, height };
    const seen = new Set([root]), body = channel(comp.inputs, 'layers').map(id => nodeSvg(graph, id, {}, seen)).join('');
    const bg = color(comp.inputs?.background, 'none', 'composite background');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${r3(width)}" height="${r3(height)}" viewBox="0 0 ${r3(own.width)} ${r3(own.height)}" preserveAspectRatio="none">${bg !== 'none' ? `<rect width="100%" height="100%" fill="${esc(bg)}"/>` : ''}${body}</svg>`;
}

/**
 * Where a run keeps a drawing an agent sent as code: the `.draw.tsx` itself, as the run's evidence
 * (`runs/<run>/evidence/<uid>.<channel>-<time>.draw.tsx`), and the record that says so. Code is the drawing's source of
 * truth; the SVG in the annotate reply is only what the screen showed.
 */
export function drawingEvidence({ uid, channel, t, frame }) {
    const safe = v => String(v ?? '').replace(/[^\w.-]+/g, '-');
    const when = new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.(\d+)Z$/, '$1Z');
    const name = `${safe(uid)}.${safe(channel)}-${when}.draw.tsx`;
    return { name, record: { src: 'operator', kind: 'evidence', what: 'drawing', file: `evidence/${name}`, mime: 'text/tsx', ...(frame ? { frame } : {}) } };
}
/** An empty drawing (clears the overlay). */
export const EMPTY_DRAWING = Object.freeze({ id: 'draw:empty', nodes: { composite: { id: 'composite', type: 'composite', inputs: {} } }, outputs: ['composite'] });

/**
 * Pixels as drawing nodes: the image cut into at most `cells` × `cells` blocks, each block's mean colour, and runs of
 * one colour in a row merged into one rect. Blocks that are nearly transparent are left out. → [{ x, y, w, h, fill }]
 * in the placement's coordinates.
 */
export function bitmapShapes(img, place, { cells = 48 } = {}) {
    const cw = Math.min(cells, img.width), ch = Math.min(cells, img.height);
    const bw = img.width / cw, bh = img.height / ch, sx = place.w / img.width, sy = place.h / img.height, out = [];
    const hex2 = v => Math.round(v).toString(16).padStart(2, '0');
    for (let cy = 0; cy < ch; cy++) {
        let run = null;
        for (let cx = 0; cx < cw; cx++) {
            let r = 0, g = 0, b = 0, al = 0, n = 0;
            for (let y = Math.floor(cy * bh); y < Math.floor((cy + 1) * bh); y++)
                for (let x = Math.floor(cx * bw); x < Math.floor((cx + 1) * bw); x++) {
                    const i = (y * img.width + x) * 4;
                    r += img.data[i];
                    g += img.data[i + 1];
                    b += img.data[i + 2];
                    al += img.data[i + 3];
                    n++;
                }
            const fill = n && al / n >= 16 ? `#${hex2(r / n)}${hex2(g / n)}${hex2(b / n)}${al / n < 250 ? hex2(al / n) : ''}` : null;
            if (run && run.fill === fill)
                run.w += bw * sx;
            else {
                if (run?.fill)
                    out.push(run);
                run = { x: place.x + cx * bw * sx, y: place.y + cy * bh * sy, w: bw * sx, h: bh * sy, fill };
            }
        }
        if (run?.fill)
            out.push(run);
    }
    return out;
}

/**
 * The graph with every image and raster layer replaced by a group of rect nodes (bitmapShapes). `pixelsOf(node)`
 * returns the node's pixels ({ width, height, data } RGBA) or null; a bitmap whose pixels cannot be read is refused.
 */
export async function vectorizeBitmaps(graph, pixelsOf, opts) {
    const nodes = { ...graph.nodes };
    for (const [id, node] of Object.entries(graph.nodes)) {
        if (!BITMAPS.includes(node.type))
            continue;
        const img = await pixelsOf(node);
        if (!img)
            fail(`${node.type} ${id}: its pixels could not be read, so it cannot be drawn as shapes`);
        const a = node.inputs ?? {};
        const place = node.type === 'image'
            ? { x: num(a.x, 0, 'x'), y: num(a.y, 0, 'y'), w: num(a.w, 0, 'w') || img.width, h: num(a.h, 0, 'h') || img.height }
            : { x: 0, y: 0, w: num(a.width, 0, 'width') || img.width, h: num(a.height, 0, 'height') || img.height };
        const rects = bitmapShapes(img, place, opts);
        const children = {};
        rects.forEach((r, i) => {
            const rid = `${id}.px${i + 1}`;
            nodes[rid] = { id: rid, type: 'rect', inputs: { x: r.x, y: r.y, w: r.w, h: r.h, fill: r.fill, strokeWidth: 0 } };
            children[`children.${i + 1}`] = { wire: { node: rid, port: 'out' } };
        });
        nodes[id] = { id, type: 'group', label: node.label ?? `${node.type} as shapes`, inputs: children, meta: { ...(node.meta ?? {}), vectorized: node.type } };
    }
    return { ...graph, nodes };
}

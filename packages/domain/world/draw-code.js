/**
 * A DRAWING AS CODE: the draw editor's op graph written as the text of a `.draw.tsx` (docs/formats.md § code as the
 * source of truth, docs/computer-use.md § the overlay). Pure, with no dependencies, so every door that takes a drawing
 * as an op graph (the draw applet, the local host's annotate, the platform's computer_annotate) keeps it as the same
 * code.
 *
 * `drawTree` is the one reading of a graph as a tree of elements: one element per node, its attributes the node's
 * inputs (the draw applet's code write-back diffs two of these trees). `drawCode` writes a tree as text. A drawing
 * the vocabulary has no tag for (pixels in no file, a connector, a wired input) is refused by name, never written as
 * something else.
 */

/** The node type of a link to another drawing. */
const LINK_NODE = 'draw.instance';
const INSTANCE_REF_KEY = '__instance';
const NODE_ASSET_PARAM = '__asset';
const DEFAULT_SIZE = { w: 1280, h: 720 };
const MAX_CHANNELS = 4096;

const SETS = { composite: ['layers'], group: ['children'], compound: ['children'] };
const SINGLE = { clip: ['content', 'mask'] };
const SOURCES = new Set(['rect', 'ellipse', 'polygon', 'path', 'text', 'brush-stroke']);
const DATA = new Set(['sketch']);
const PIXELS = new Set(['image', 'raster-layer']);
const MODIFIERS = new Set(['transform', 'offset', 'array', 'mirror', 'stroke', 'fill', 'blur', 'levels', 'threshold', 'adjust', 'crop', 'bucket-fill']);
for (const m of MODIFIERS)
    SINGLE[m] = ['in'];

const num = n => String(Number.isInteger(n) ? n : Number(n.toFixed(6)));
const pt = p => `${num(p.x)} ${num(p.y)}`;
const isWire = v => !!v && typeof v === 'object' && !Array.isArray(v) && !!v.wire && typeof v.wire.node === 'string' && typeof v.wire.port === 'string';
const literal = (node, key) => {
    const v = node?.inputs?.[key];
    return isWire(v) ? v.value : v ?? undefined;
};
/** The wires into a numbered set (`layers.1`, `layers.2` …), in channel order. */
function channel(node, set) {
    const out = [];
    for (let i = 1; i <= MAX_CHANNELS; i++) {
        const v = node?.inputs?.[`${set}.${i}`];
        if (isWire(v))
            out.push(v.wire);
    }
    return out;
}
const sourceOf = meta => (meta?.source && typeof meta.source === 'object' ? meta.source : undefined);

/** The editor's subpaths as an SVG path (absolute M L C Q Z): what a `<path d>` says. */
export function pathData(subpaths) {
    return subpaths
        .map(s => {
        const segs = s.segs.map(g => (g.c1 && g.c2 ? `C ${pt(g.c1)} ${pt(g.c2)} ${pt(g.to)}` : g.c1 ? `Q ${pt(g.c1)} ${pt(g.to)}` : `L ${pt(g.to)}`));
        return [`M ${pt(s.start)}`, ...segs, ...(s.closed ? ['Z'] : [])].join(' ');
    })
        .join(' ');
}

const metaOf = graph => {
    const m = graph.meta ?? {};
    return { width: m.width ?? DEFAULT_SIZE.w, height: m.height ?? DEFAULT_SIZE.h, background: m.background, pages: m.pages };
};

/** The first page's composite: the first page's, else `composite`, else the first output, else any composite node. */
export function compositeId(graph) {
    const first = metaOf(graph).pages?.[0]?.compositeId;
    if (first && graph.nodes[first])
        return first;
    if (graph.nodes.composite)
        return 'composite';
    const out = graph.outputs?.[0];
    if (out && graph.nodes[out])
        return out;
    return Object.values(graph.nodes).find(n => n.type === 'composite')?.id ?? 'composite';
}

/** The ordered pages of a drawing (one default page for a graph whose meta lists none). */
export function listPages(graph) {
    const m = metaOf(graph);
    if (m.pages && m.pages.length)
        return m.pages.map(p => (p.width != null && p.height != null ? p : { ...p, width: p.width ?? m.width, height: p.height ?? m.height }));
    return [{ id: 'page_0', name: 'Page 1', width: m.width, height: m.height, background: m.background, compositeId: compositeId(graph) }];
}

function pageSizeOf(graph, compId) {
    const pages = listPages(graph), page = pages.find(p => p.compositeId === compId) ?? pages[0], m = metaOf(graph);
    return { w: page?.width ?? m.width, h: page?.height ?? m.height };
}

/**
 * Why a placed image's or a raster layer's pixels cannot be written, or undefined (and `attrs.src` set) when they are
 * in a file beside the code.
 */
function pixelsSrc(inputs, attrs, what) {
    const asset = inputs[NODE_ASSET_PARAM];
    if (asset?.kind === 'file' && asset.$file) {
        attrs.src = asset.$file;
        return undefined;
    }
    if (inputs.src?.kind === 'link')
        return `${what} is linked by Drive id; a drawing in code names its image file (src="…png")`;
    if (asset?.kind === 'url')
        return `${what}'s pixels come from a URL; a drawing in code names its image file (src="…png")`;
    return `${what} holds pixels that are in no file yet; a drawing in code names its image file (src="…png"), never the pixels`;
}

/** A drawing as the elements its code writes (the root is the `<drawing>`). */
export function drawTree(graph) {
    const compId = compositeId(graph), comp = graph.nodes[compId], { w, h } = pageSizeOf(graph, compId);
    const background = literal(comp, 'background');
    const name = graph.meta?.name;
    const root = {
        id: compId,
        tag: 'drawing',
        attrs: { ...(typeof name === 'string' ? { name } : {}), width: w, height: h, ...(background !== undefined ? { background } : {}) },
        children: [],
        ...(sourceOf(comp?.meta) ? { source: sourceOf(comp?.meta) } : {})
    };
    const seen = new Set();
    const node = (id, top) => {
        const n = graph.nodes[id];
        if (!n || seen.has(id))
            return { id, tag: 'missing', attrs: {}, children: [], unwritable: `node ${id} is missing or drawn twice` };
        seen.add(id);
        const label = n.label, sets = SETS[n.type] ?? [], singles = SINGLE[n.type] ?? [], attrs = {};
        let unwritable;
        if (PIXELS.has(n.type))
            unwritable = pixelsSrc(n.inputs, attrs, label ?? `a ${n.type}`);
        if (n.type === LINK_NODE) {
            const ref = literal(n, INSTANCE_REF_KEY);
            attrs.src = ref && typeof ref === 'object' ? ref.path ?? ref.assetPath ?? '' : '';
            if (!attrs.src)
                unwritable = `${label ?? 'a link'} names no drawing; a link in code names its file (src="…draw.tsx")`;
        }
        for (const [k, v] of Object.entries(n.inputs)) {
            if (v === undefined || k === INSTANCE_REF_KEY || singles.includes(k) || sets.some(s => k === s || k.startsWith(`${s}.`)))
                continue;
            if (PIXELS.has(n.type) && (k === NODE_ASSET_PARAM || k === 'src'))
                continue;
            if (isWire(v))
                unwritable ??= `${label ?? n.type}'s ${k} is wired in the graph; a drawing in code writes it as a literal`;
            // A path's subpaths are its d, in their place among its attributes.
            if (n.type === 'path' && k === 'subpaths' && Array.isArray(v))
                attrs.d = pathData(v);
            else if (n.type === 'brush-stroke' && k === 'points' && Array.isArray(v))
                attrs.points = v.map(p => [p.x, p.y]);
            else
                attrs[k] = v;
        }
        const tag = top && n.type === 'group' ? 'layer' : n.type === LINK_NODE ? 'link' : n.type;
        if (n.type !== 'group' && n.type !== LINK_NODE && !SOURCES.has(n.type) && !DATA.has(n.type) && !PIXELS.has(n.type) && !MODIFIERS.has(n.type) && n.type !== 'compound' && n.type !== 'clip')
            unwritable = `${label ? `${label} (a ${n.type})` : `a ${n.type}`} is not written into code yet (a drawing in code holds shapes, images, sketches, links, groups and modifiers)`;
        const children = [...sets.flatMap(s => channel(n, s).map(b => b.node)), ...singles.map(p => (isWire(n.inputs[p]) ? n.inputs[p].wire.node : null)).filter(x => !!x)];
        return {
            id,
            tag,
            attrs: { ...(label !== undefined ? { label } : {}), ...attrs, ...(n.disabled ? { disabled: true } : {}) },
            children: children.map(c => node(c, false)),
            ...(sourceOf(n.meta) ? { source: sourceOf(n.meta) } : {}),
            ...(unwritable ? { unwritable } : {}),
            label: label ?? (tag === 'layer' && typeof attrs.name === 'string' ? `layer ${attrs.name}` : `the ${tag}`)
        };
    };
    root.children = channel(comp, 'layers').map(b => node(b.node, true));
    // Every further page is an artboard after the drawing's layers.
    for (const page of listPages(graph).filter(p => p.compositeId !== compId)) {
        const board = graph.nodes[page.compositeId], bg = literal(board, 'background') ?? page.background;
        root.children.push({
            id: page.compositeId,
            tag: 'artboard',
            attrs: { name: page.name, width: page.width, height: page.height, ...(bg !== undefined ? { background: bg } : {}) },
            children: channel(board, 'layers').map(b => node(b.node, true)),
            ...(sourceOf(board?.meta) ? { source: sourceOf(board?.meta) } : {}),
            label: `artboard ${page.name}`,
            ...(board ? {} : { unwritable: `artboard ${page.name} has no composite node` })
        });
    }
    return root;
}

const ATTR = /^[A-Za-z_][\w-]*$/;
function attrText(key, value) {
    if (!ATTR.test(key))
        throw Error(`the attribute ${JSON.stringify(key)} has no name a tag can take`);
    if (typeof value === 'string' && !/["\\{}<>\n\r&]/.test(value))
        return `${key}="${value}"`;
    return `${key}={${JSON.stringify(value)}}`;
}
function elementText(t, depth) {
    const pad = '  '.repeat(depth);
    const attrs = Object.entries(t.attrs).filter(([, v]) => v !== undefined).map(([k, v]) => attrText(k, v));
    const open = `${pad}<${t.tag}${attrs.map(a => ` ${a}`).join('')}`;
    if (!t.children.length)
        return `${open} />`;
    return `${open}>\n${t.children.map(c => elementText(c, depth + 1)).join('\n')}\n${pad}</${t.tag}>`;
}
function firstUnwritable(t) {
    if (t.unwritable)
        return t.unwritable;
    for (const c of t.children) {
        const r = firstUnwritable(c);
        if (r)
            return r;
    }
    return undefined;
}

/**
 * The text of the `.draw.tsx` that declares `graph`: `export default () => (<drawing …>…</drawing>);`. `size` is the
 * frame a graph with no size of its own is drawn in. → `{ kind: 'ok', text }`, or `{ kind: 'refused', reason }` when
 * the drawing holds what code cannot say.
 */
export function drawCode(graph, { size } = {}) {
    const sized = size && graph.meta?.width === undefined && graph.meta?.height === undefined ? { ...graph, meta: { ...graph.meta, width: size.width, height: size.height } } : graph;
    try {
        const tree = drawTree(sized);
        const reason = firstUnwritable(tree);
        if (reason)
            return { kind: 'refused', reason };
        return { kind: 'ok', text: `export default () => (\n${elementText(tree, 1)}\n);\n` };
    }
    catch (e) {
        return { kind: 'refused', reason: e.message };
    }
}

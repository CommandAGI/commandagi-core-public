/**
 * The map (pure; docs/home.md § the map): an app's files laid out on the unit sphere by what they are about, as the
 * embeddings data gives them (docs/embeddings.md § the API; the vectors, the layout and the clusters are
 * embeddings.js's). This module decides what the sphere shows: which colour a point wears, how many pixels its dot
 * is, the buffers the renderer copies, a point's name and folder, what a lasso takes, what a search finds, which
 * points are a point's neighbours when the data names none, which cluster labels show without overlapping, and the
 * sphere's honest states. Nothing here reads a file, a network or the
 * DOM; packages/appkit/workbench/embeddings-view.js draws it and the bundled part `embeddings-sphere` renders it.
 *
 *   a point     { id, address, type, title, position: [x, y, z] on the unit sphere, cluster: <cluster id> | null,
 *                 thumbnail: url | null, importance?: 0..1, codes?: ['naics:541511'], tags?: ['robotics'] }
 *   a cluster   { id, label (null until the model named it), centroid: [x, y, z], size }
 *   an answer   { points, clusters, pending, total }: the API's; `status` and `error` are the reader's
 */

import { codeAtDepth } from './classification.js';

/**
 * The categorical hues, in fixed order (a cluster keeps its slot while the list holds), one set a theme: eight hues
 * validated for the dark and the light surface (the data-viz palette, checked 2026-11-06: every adjacent pair clears
 * the colour-vision floors in both modes). A ninth cluster wears the neutral: a generated hue would be no hue.
 */
export const SERIES_HUES = Object.freeze({
    dark: Object.freeze(['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767']),
    light: Object.freeze(['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948']),
});
/** What a point of no cluster (or past the eighth) wears: the shell's muted ink of each theme. */
export const NEUTRAL = Object.freeze({ dark: '#6b7078', light: '#9a9ea6' });
/** Fewer points than this make no map worth a sphere: the view says how many there are and stops. */
export const TOO_FEW = 3;

/**
 * The state the view draws (docs/home.md § the map): a failed read says why (never the empty words), files still
 * being embedded with none placed yet say they wait, nothing says nothing, a handful says "too few to cluster" (the
 * data clusters nothing it cannot), else the sphere.
 */
export function viewerState({ status = 'ready', points = [], clusters = [], pending = 0, error = null } = {}) {
    if (status === 'error')
        return 'failed';
    if (status === 'loading' && !points.length)
        return 'loading';
    if (!points.length)
        return pending > 0 ? 'waiting' : 'empty';
    if (points.length < TOO_FEW || !clusters.length)
        return 'tiny';
    return 'ready';
}

/**
 * What a map can colour by: 'cluster', 'type', 'tag', or `code:<depth>` (a code cut to `depth` characters, 2 to 6:
 * `code:2` is a NAICS sector). The depths a person chooses from are {@link CODE_DEPTHS}.
 */
export const CODE_DEPTHS = Object.freeze([2, 3, 4, 5, 6]);
const codeDepth = by => (typeof by === 'string' && by.startsWith('code:') ? Number(by.slice(5)) || 2 : null);

/**
 * The group a point is in when the map colours by `by` (not 'cluster'): its type; its first tag; or its first code cut
 * to the depth (`codeAtDepth`). Null: the point has no tag or no code, and wears the neutral.
 */
export function groupOf(point, by) {
    if (by === 'type')
        return String(point?.type ?? '');
    if (by === 'tag')
        return Array.isArray(point?.tags) && point.tags.length ? String(point.tags[0]) : null;
    const depth = codeDepth(by);
    if (depth)
        return Array.isArray(point?.codes) && point.codes.length ? codeAtDepth(point.codes[0], depth) : null;
    return null;
}

/**
 * Which series each point belongs to: by its cluster (the cluster's place in the list; a point of no cluster is -1),
 * by its type (the distinct types, A–Z, so a type keeps its colour whatever else is on the sphere), or by its tag or
 * code group (the groups with the most points first, so the eight hues go to the largest; a point of none is -1).
 * → Map(id → index).
 */
export function seriesOf(points, clusters, by = 'cluster') {
    const index = new Map();
    if (by !== 'cluster') {
        const slot = new Map(seriesNames(points, clusters, by).map((t, i) => [t, i]));
        for (const p of points) {
            const g = groupOf(p, by);
            index.set(p.id, g == null ? -1 : slot.get(g) ?? -1);
        }
        return index;
    }
    const slot = new Map(clusters.map((c, i) => [c.id, i]));
    for (const p of points)
        index.set(p.id, p.cluster == null ? -1 : slot.get(p.cluster) ?? -1);
    return index;
}
/**
 * What a map colours by: `asked` (the new tab asks 'type'), except that points of one type colour by cluster, since one
 * hue says nothing that the note does not, and the clusters' labels are what such a map has to tell.
 */
export function colourBy(points, asked = 'cluster') {
    return asked === 'type' && new Set(points.map(p => String(p.type ?? ''))).size > 1 ? 'type' : 'cluster';
}
/**
 * The series' names in slot order: the clusters' labels (null while the model has not named one), the types A–Z, or the
 * tag or code groups, most points first (then A–Z).
 */
export function seriesNames(points, clusters, by = 'cluster') {
    if (by === 'cluster')
        return clusters.map(c => c.label ?? null);
    if (by === 'type')
        return [...new Set(points.map(p => String(p.type ?? '')))].sort();
    const counts = new Map();
    for (const p of points) {
        const g = groupOf(p, by);
        if (g != null)
            counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || (a < b ? -1 : a > b ? 1 : 0));
}
/** The hex a series slot wears in `theme` ('dark' | 'light'): its hue, or the neutral past the eighth or at -1. */
export function seriesColor(slot, theme = 'dark') {
    const hues = SERIES_HUES[theme] ?? SERIES_HUES.dark;
    return slot >= 0 && slot < hues.length ? hues[slot] : NEUTRAL[theme] ?? NEUTRAL.dark;
}
/** '#rrggbb' → [r, g, b] in 0..1. */
export function hexToRgb(hex) {
    const n = parseInt(String(hex).replace('#', '').slice(0, 6), 16);
    return Number.isFinite(n) ? [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255] : [1, 1, 1];
}

/**
 * A point's dot, in CSS pixels on the screen: its importance (0..1, what the data says of it: its links, its reads)
 * between `min` and `max`; a point that says none sits a third of the way. A dot is flat and keeps its size in pixels
 * at every zoom (owner, 2026-11-06: flat dots on the screen, not shaded spheres): the renderer draws it as a
 * screen-space disc of one colour, with no light on it.
 */
export const DOT_PIXELS = Object.freeze({ min: 5, max: 9 });
export function pointPixels(point, { min = DOT_PIXELS.min, max = DOT_PIXELS.max } = {}) {
    const w = Number.isFinite(point?.importance) ? Math.min(1, Math.max(0, point.importance)) : 1 / 3;
    return min + w * (max - min);
}

/**
 * The buffers the renderer copies (one point cloud for every point, so 10 000 points are one draw): a point's place on
 * the sphere of `radius` as [x, y, z], its colour as [r, g, b], and its dot's diameter in CSS pixels. No matrix: a dot
 * has no size in the world. `colorOf(point)` gives a hex; `sizeOf(point)` pixels. Pure arrays, so a node test can time
 * them.
 */
export function pointBuffers(points, { colorOf, sizeOf = pointPixels, radius = 1 } = {}) {
    const n = points.length, positions = new Float32Array(3 * n), colors = new Float32Array(3 * n), sizes = new Float32Array(n), rgb = new Map();
    for (let i = 0; i < n; i++) {
        const p = points[i], [x = 0, y = 0, z = 0] = p.position ?? [];
        positions[3 * i] = x * radius; positions[3 * i + 1] = y * radius; positions[3 * i + 2] = z * radius;
        sizes[i] = sizeOf(p);
        const hex = colorOf(p);
        let c = rgb.get(hex);
        if (!c)
            rgb.set(hex, c = hexToRgb(hex));
        colors[3 * i] = c[0]; colors[3 * i + 1] = c[1]; colors[3 * i + 2] = c[2];
    }
    return { positions, colors, sizes };
}

const dot = (a, b) => (a?.[0] ?? 0) * (b?.[0] ?? 0) + (a?.[1] ?? 0) * (b?.[1] ?? 0) + (a?.[2] ?? 0) * (b?.[2] ?? 0);
/**
 * A point's nearest neighbours on the sphere when the data names none: the `k` other points with the greatest cosine of
 * their places on the sphere (the layout keeps what is alike near, so this is a fair stand-in, and the view says it is
 * the layout's). → [{ id, similarity }], nearest first. `similarity` is that cosine, in [-1, 1], read as the data's is
 * (1: alike). A distance shown as a score read 0.00 for the nearest (owner's screenshot, 2026-11-06).
 */
export function nearestOnSphere(points, id, k = 12) {
    const at = points.find(p => p.id === id);
    if (!at)
        return [];
    return points.filter(p => p.id !== id).map(p => ({ id: p.id, similarity: dot(at.position, p.position) })).sort((a, b) => b.similarity - a.similarity).slice(0, k);
}

/** The last segment of a path or an address. */
const lastOf = s => String(s ?? '').replace(/\/+$/, '').split('/').pop() ?? '';
/**
 * The name a point shows (its hover card, its neighbour row, its search hit, the right dock): its title, else its file
 * name, else the last segment of its address. A file that declares no title (a `.script.tsx`) has the title "" in the
 * data, so the title alone named nothing. `developer` false shows a file name without its extensions (document-kinds.js).
 */
export function pointName(point, { developer = true } = {}) {
    const title = String(point?.title ?? '').trim();
    if (title)
        return title;
    // A file's own name is shown as the shell shows file names: without its extensions unless in developer mode.
    const file = String(point?.name ?? '').trim() || lastOf(point?.address);
    return file ? displayName(file, { developer }) : String(point?.id ?? '');
}
/** The folder a point's file is in, as the Home's rows hint it: its path in the drive, "/" at the root. */
export function pointFolder(point) {
    if (typeof point?.path === 'string')
        return point.path.replace(/^\/+|\/+$/g, '') || '/';
    const rest = String(point?.address ?? '').replace(/^[a-z]+:\/\/(home\/)?[^/]+\/?/, '');
    return rest.split('/').slice(0, -1).join('/') || '/';
}
/** The small line under a point's name: its kind and its folder. */
export const pointHint = point => [String(point?.type ?? ''), pointFolder(point)].filter(Boolean).join(' · ');

/** Whether (x, y) is inside the polygon [[x, y], …] (the even–odd rule). */
export function pointInPolygon(x, y, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi)
            inside = !inside;
    }
    return inside;
}
/**
 * The points a lasso takes: those whose projection (`project(point)` → [x, y] in the same pixels as the polygon, or
 * null for a point the camera does not see: behind the sphere) falls inside the drawn polygon. A polygon of fewer than
 * three corners takes nothing.
 */
export function lassoSelect(points, polygon, project) {
    if (polygon.length < 3)
        return [];
    const taken = [];
    for (const p of points) {
        const at = project(p);
        if (at && pointInPolygon(at[0], at[1], polygon))
            taken.push(p.id);
    }
    return taken;
}

/**
 * The points a search finds, best first: a title that starts with the words, then a title that holds them, then an
 * address that holds them. Case does not matter. The words are a filter on titles, not a sentence read by a program.
 */
export function searchPoints(points, query, limit = 8) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q)
        return [];
    const rank = p => { const t = pointName(p).toLowerCase(); return t.startsWith(q) ? 0 : t.includes(q) ? 1 : String(p.address ?? '').toLowerCase().includes(q) ? 2 : -1; };
    return points.map(p => [rank(p), p]).filter(([r]) => r >= 0).sort((a, b) => a[0] - b[0] || pointName(a[1]).localeCompare(pointName(b[1]))).slice(0, limit).map(([, p]) => p);
}

/**
 * How strongly a cluster's label shows for how much its centroid faces the camera (`facing`: the cosine between the
 * centroid and the camera's direction, 1 straight at it, −1 behind the sphere): full on the near face, gone past the
 * limb, a soft fade between.
 */
export function labelOpacity(facing) {
    return Math.min(1, Math.max(0, (facing - 0.1) / 0.5));
}

/**
 * The names the viewer shows for the clusters, in slot order: the label the model wrote, else `unnamed(index)`. Two
 * clusters never show one name: a repeat (case and spacing aside) is told apart by its number among the same name,
 * "finance · 2". The data's labeller already gives each cluster its own (embeddings.js `withTaken`); this is the guard.
 */
export function uniqueNames(clusters, unnamed) {
    const seen = new Map();
    const key = s => s.trim().toLowerCase().replace(/\s+/g, ' ');
    return clusters.map((c, i) => {
        const name = c?.label || unnamed(i), k = key(name), n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        return n === 1 ? name : `${name} · ${n}`;
    });
}

/**
 * Which cluster labels show, so that no two overlap on the screen (owner, 2026-11-06: labels drew on top of each
 * other). `labels`: [{ id, x, y (the label's centre in CSS px), w, h (its box), rank (higher wins: the cluster's
 * size), opacity (labelOpacity of its facing), shown (it showed in the last frame) }]. Greedy, best first: the
 * `forced` label (the cluster of the point under the pointer) leads, then by rank weighted by how much it faces the
 * camera, so a label at the limb gives way to one in front. A label that overlaps one already placed fades out.
 * Two labels that both showed last frame need a real overlap to part, while a hidden one needs `gap` pixels of room
 * to come back: so a turn of the sphere does not make a pair flicker at the point where they touch.
 * → Set of the ids that show.
 */
export function labelLayout(labels, { forced = null, gap = 6 } = {}) {
    const score = l => (l.id === forced ? Infinity : (l.rank ?? 0) * (0.25 + (l.opacity ?? 1)));
    const order = labels.filter(l => (l.opacity ?? 1) > 0.02 || l.id === forced).sort((a, b) => score(b) - score(a) || String(a.id).localeCompare(String(b.id)));
    const placed = [], shown = new Set();
    const clash = (a, b) => {
        const m = a.shown && b.shown ? 0 : gap;
        return Math.abs(a.x - b.x) * 2 < a.w + b.w + 2 * m && Math.abs(a.y - b.y) * 2 < a.h + b.h + 2 * m;
    };
    for (const l of order) {
        if (placed.some(p => clash(l, p)))
            continue;
        placed.push(l);
        shown.add(l.id);
    }
    return shown;
}

/**
 * The query of a view of the files (`GET /me/embeddings?…`, `GET /me/graph?…`): the kinds checked in its filter (none:
 * every kind), the drive and the folder. `drive`: the pane's drive address; another account's home
 * (`cloud://home/<id>`, not `own`, the signed-in account's id) is named as its drive, as the shell reads such a home.
 * `folder`: the view's folder (the new tab's; an app's view is of the whole drive, '').
 */
export function mapQuery({ kinds = [], drive = null, own = null, folder = '' } = {}) {
    const other = /^cloud:\/\/home\/([^/]+)$/.exec(drive ?? '')?.[1];
    return new URLSearchParams({
        ...(kinds.length ? { kinds: [...kinds].sort().join(',') } : {}),
        ...(other && other !== own ? { owner: 'user', ownerScope: other } : {}),
        ...(folder ? { folder } : {}),
    });
}

/**
 * The views of the files there are: the map (by what they say) and the graph (by what they name). Each is one view
 * for every kind, with a filter of kinds (owner, 2026-11-06: "one embedding viewer, not one per type").
 */
export const FILE_VIEWS = Object.freeze(['map', 'graph']);
/**
 * A view's state, as a pane keeps it and its page says it: `{ of: 'map' | 'graph', kinds: [kind] (sorted, unique;
 * none: every kind), folder: '' | <folder> }`. Its page is `/<of>?kinds=a,b&folder=…` (`viewHref`), which a deep link
 * opens and `viewOfHref` reads back. Anything else is no view.
 */
export function fileView({ of, kinds = [], folder = '', edges = [], period = '', node = '', depth = 1 } = {}) {
    if (!FILE_VIEWS.includes(of))
        return null;
    const list = xs => [...new Set((Array.isArray(xs) ? xs : []).map(k => String(k).trim()).filter(Boolean))].sort();
    const view = { of, kinds: list(kinds), folder: String(folder ?? '').replace(/^\/+|\/+$/g, '') };
    // A graph also filters its edges: by kind (`imports`, `flow:trade`) and a flow's period.
    return of === 'graph' ? { ...view, edges: list(edges), period: String(period ?? '').trim(), ...(node ? { node: String(node), depth: Math.min(3, Math.max(1, Number(depth) || 1)) } : {}) } : view;
}
export function viewHref(view) {
    const v = fileView(view);
    if (!v)
        return null;
    const q = new URLSearchParams({ ...(v.kinds.length ? { kinds: v.kinds.join(',') } : {}), ...(v.folder ? { folder: v.folder } : {}), ...(v.edges?.length ? { edges: v.edges.join(',') } : {}), ...(v.period ? { period: v.period } : {}), ...(v.node ? { node: v.node, depth: String(v.depth) } : {}) });
    return `/${v.of}${q.size ? `?${q}` : ''}`;
}
export function viewOfHref(href) {
    const [path, query = ''] = String(href ?? '').split('?');
    const of = path.replace(/^\/+|\/+$/g, '');
    if (!FILE_VIEWS.includes(of))
        return null;
    const q = new URLSearchParams(query);
    return fileView({ of, kinds: q.getAll('kinds').flatMap(k => k.split(',')), folder: q.get('folder') ?? '', edges: q.getAll('edges').flatMap(k => k.split(',')), period: q.get('period') ?? '', node: q.get('node') ?? '', depth: q.get('depth') ?? 1 });
}
/** The kinds checked after a click on `kind`'s chip: it joins or leaves. None left means every kind. */
export function toggleKind(kinds, kind) {
    const set = new Set(kinds);
    if (set.has(kind))
        set.delete(kind);
    else
        set.add(kind);
    return [...set].sort();
}
/**
 * The filter's chips: one a kind the folder holds (`counts`, the data's `kinds`: [{ kind, count }], most first), with
 * its count and whether it is checked. A checked kind the folder holds none of keeps its chip (count 0), so it can be
 * unchecked. → [{ kind, count, checked }].
 */
export function kindChips(counts = [], checked = []) {
    const on = new Set(checked), seen = new Set();
    const chips = (Array.isArray(counts) ? counts : []).filter(c => c && c.kind != null && !seen.has(String(c.kind)) && seen.add(String(c.kind))).map(c => ({ kind: String(c.kind), count: Number(c.count) || 0, checked: on.has(String(c.kind)) }));
    for (const k of [...on].sort())
        if (!seen.has(k))
            chips.push({ kind: k, count: 0, checked: true });
    return chips;
}
/**
 * What a view shows of what its query holds, said honestly: `shown` files of `total`, and whether the cap cut it
 * (`capped`: more files than `cap`, so the view holds the most recently changed `cap`). A file with no vector yet is in
 * `total` and not shown, so `shown < total` alone is not a cap.
 */
export function capOf({ shown = 0, total = 0, cap = 0 } = {}) {
    return { shown, total, cap, capped: cap > 0 && total > cap };
}
import { displayName } from './document-kinds.js';

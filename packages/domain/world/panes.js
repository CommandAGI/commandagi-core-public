/**
 * Split layout inside a tab: a binary tree of panes (after jterm's state/tree.ts).
 * Pure data; every operation returns a new tree. `ratio` is the share of the first child.
 * Leaves hold only a pane id — the pane's view state lives beside the tree, keyed by id.
 */
export const MIN_RATIO = 0.08;
export const leaf = paneId => ({ kind: 'leaf', paneId });
export const split = (id, axis, ratio, a, b) => ({ kind: 'split', id, axis, ratio, children: [a, b] });
export const clampRatio = r => Number.isFinite(r) ? Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, r)) : 0.5;
export function paneIds(node) { return node.kind === 'leaf' ? [node.paneId] : [...paneIds(node.children[0]), ...paneIds(node.children[1])]; }
/** Replace leaf `paneId` with a split holding it and a new pane after it; `axis` x = side by side, y = stacked. */
export function splitPane(root, paneId, axis, newPaneId, nextId) {
    const all = paneIds(root);
    if (!all.includes(paneId))
        throw Error(`unknown pane ${paneId}`);
    if (all.includes(newPaneId))
        throw Error(`pane ${newPaneId} already exists`);
    const walk = n => n.kind === 'leaf' ? (n.paneId === paneId ? split(nextId(), axis, 0.5, n, leaf(newPaneId)) : n) : { ...n, children: n.children.map(walk) };
    return walk(root);
}
/**
 * A pane waiting for something to open: the file viewer with no file chosen, at whatever folder it is in (its `cwd`). It
 * is what a new tab and a new split show (workbench.newTab), and the first thing opened from the explorer, search or an
 * app's link fills it.
 */
export const isBlank = pane => pane?.kind === 'files' && !pane.selected;
/**
 * Where a file opened from the explorer (or search, or git) goes: the pane of this tab already showing it (the focused
 * one first), else the focused pane when it is blank (`isBlank`), else by `mode` (explorer.openFiles): a new tab
 * (`tab`), a new pane split to the right of the focused one (`split`), or the focused pane (`here`). Before it makes a
 * new tab, the shell looks for the file in its other tabs. `shows(paneState)` says whether a pane shows the file.
 */
export function fileOpenTarget(root, panes, focus, shows, mode = 'tab') {
    const ids = paneIds(root), open = [focus, ...ids].find(id => ids.includes(id) && panes[id] && shows(panes[id]));
    if (open)
        return { action: 'focus', paneId: open };
    if (isBlank(panes[focus]) || mode === 'here')
        return { action: 'fill', paneId: focus };
    return { action: mode === 'split' ? 'split' : 'tab', paneId: focus };
}
/** Remove a pane; its sibling takes the parent's place. Returns null when the last pane is closed. */
export function closePane(root, paneId) {
    if (root.kind === 'leaf')
        return root.paneId === paneId ? null : root;
    const [a, b] = root.children.map(c => closePane(c, paneId));
    if (!a)
        return b;
    if (!b)
        return a;
    return { ...root, children: [a, b] };
}
export function setRatio(root, splitId, ratio) {
    if (root.kind === 'leaf')
        return root;
    if (root.id === splitId)
        return { ...root, ratio: clampRatio(ratio) };
    return { ...root, children: root.children.map(c => setRatio(c, splitId, ratio)) };
}
/** Flatten into percentage rectangles. Dividers sit over the seam, so siblings meet exactly. */
export function layout(root, rect = { left: 0, top: 0, width: 100, height: 100 }) {
    const panes = [], dividers = [];
    const walk = (n, r) => {
        if (n.kind === 'leaf')
            return void panes.push({ paneId: n.paneId, rect: r });
        const ratio = clampRatio(n.ratio);
        if (n.axis === 'x') {
            const w = r.width * ratio;
            walk(n.children[0], { ...r, width: w });
            walk(n.children[1], { ...r, left: r.left + w, width: r.width - w });
        }
        else {
            const hgt = r.height * ratio;
            walk(n.children[0], { ...r, height: hgt });
            walk(n.children[1], { ...r, top: r.top + hgt, height: r.height - hgt });
        }
        dividers.push({ id: n.id, axis: n.axis, rect: r, ratio });
    };
    walk(root, rect);
    return { panes, dividers };
}
/** The pane adjacent to `paneId` on `dir` (left/right/up/down), for keyboard focus moves; null at the edge.
 * Among panes sharing that edge the one with the longest shared border wins, then the one nearest the top-left. */
export function neighbour(root, paneId, dir) {
    const rects = layout(root).panes, from = rects.find(p => p.paneId === paneId)?.rect, eps = 1e-6;
    if (!from)
        return null;
    const horizontal = dir === 'left' || dir === 'right';
    const touches = r => dir === 'right' ? Math.abs(r.left - (from.left + from.width)) < eps : dir === 'left' ? Math.abs(r.left + r.width - from.left) < eps : dir === 'down' ? Math.abs(r.top - (from.top + from.height)) < eps : Math.abs(r.top + r.height - from.top) < eps;
    const overlap = r => horizontal ? Math.min(r.top + r.height, from.top + from.height) - Math.max(r.top, from.top) : Math.min(r.left + r.width, from.left + from.width) - Math.max(r.left, from.left);
    const hits = rects.filter(p => p.paneId !== paneId && touches(p.rect) && overlap(p.rect) > eps);
    hits.sort((a, b) => overlap(b.rect) - overlap(a.rect) || a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    return hits[0]?.paneId ?? null;
}
/** Put `subtree` beside leaf `targetId` on `side` (left/right/top/bottom); the new split is 50/50, every other ratio stays. */
export function graftTree(root, targetId, side, subtree, nextId) {
    const axis = side === 'left' || side === 'right' ? 'x' : 'y', before = side === 'left' || side === 'top';
    const walk = n => n.kind === 'leaf' ? (n.paneId === targetId ? split(nextId(), axis, 0.5, before ? subtree : n, before ? n : subtree) : n) : { ...n, children: n.children.map(walk) };
    return walk(root);
}
/** Exchange two panes' places; the shape and every ratio stay. Unknown ids or a == b leave the tree as it was. */
export function swapPanes(root, a, b) {
    const all = paneIds(root);
    if (a === b || !all.includes(a) || !all.includes(b))
        return root;
    const walk = n => n.kind === 'leaf' ? (n.paneId === a ? leaf(b) : n.paneId === b ? leaf(a) : n) : { ...n, children: n.children.map(walk) };
    return walk(root);
}
/**
 * Drag-and-drop move (after jterm's movePane): `side` left/right/top/bottom takes `paneId` out of its split (its
 * sibling takes the parent's place, keeping its ratios) and splits `targetId` 50/50 with it on that side;
 * `center` swaps the two. Moving a pane onto itself, the only pane, or an unknown pane is a no-op.
 */
export function movePane(root, paneId, targetId, side, nextId) {
    const all = paneIds(root);
    if (paneId === targetId || !all.includes(paneId) || !all.includes(targetId))
        return root;
    if (side === 'center')
        return swapPanes(root, paneId, targetId);
    if (!['left', 'right', 'top', 'bottom'].includes(side))
        throw Error(`unknown drop side ${side}`);
    return graftTree(closePane(root, paneId), targetId, side, leaf(paneId), nextId);
}
/** Share of a pane's width/height that counts as an edge; the middle beyond it is the swap target (jterm's EDGE_ZONE). */
export const EDGE_ZONE = 0.28;
/**
 * Which pane (of `layout(root).panes`) is under `point` (percent of the pane area), and which side: the nearest
 * edge, or `center` when `allowCenter` and the point is further than EDGE_ZONE from every edge. Null over `dragged`
 * itself or outside every pane. Pane drags allow center (swap); tab drags do not (there is nothing to swap with).
 */
export function dropTarget(panes, point, dragged = null, allowCenter = true) {
    const hit = panes.find(({ rect: r }) => point.x >= r.left && point.x <= r.left + r.width && point.y >= r.top && point.y <= r.top + r.height);
    if (!hit || hit.paneId === dragged)
        return null;
    const u = (point.x - hit.rect.left) / hit.rect.width, v = (point.y - hit.rect.top) / hit.rect.height;
    const [side, distance] = [['left', u], ['right', 1 - u], ['top', v], ['bottom', 1 - v]].reduce((best, e) => e[1] < best[1] ? e : best);
    return { paneId: hit.paneId, side: allowCenter && distance > EDGE_ZONE ? 'center' : side };
}
/** The highlight for a pending drop: the half of the target a split would give the dropped pane, or all of it for a swap. */
export function previewRect(r, side) {
    return side === 'left' ? { ...r, width: r.width / 2 } : side === 'right' ? { ...r, left: r.left + r.width / 2, width: r.width / 2 } : side === 'top' ? { ...r, height: r.height / 2 } : side === 'bottom' ? { ...r, top: r.top + r.height / 2, height: r.height / 2 } : { ...r };
}

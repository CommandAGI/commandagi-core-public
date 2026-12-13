/**
 * The TREEMAP lens as a `Scene2D` — a value-weighted hierarchy as nested rectangles, laid out by the
 * squarified algorithm (Bruls, Huizing & van Wijk) so tiles stay close to square and therefore
 * comparable by eye.
 *
 * The layout was the valuable part and it was stranded in a React `useMemo`: `squarify` is a pure
 * function over numbers with no view in it at all, and it is exactly what a headless thumbnail, an SVG
 * export and a test need. It lives here now, and the component asks it where the pointer is rather
 * than keeping a second copy.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathFromRect } from "@commandagi/2d-core/2d/geometry";
import { label, markedIndices, paint } from "./internal.js";
import type { LensCompileInput } from "./contract.js";

export interface TreeNode {
  name: string;
  value: number;
  children?: TreeNode[];
}

/** One laid-out tile. `path` is its position in the tree, which is what a hover identifies. */
export interface TreemapTile {
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  name: string;
  value: number;
  leaf: boolean;
  path: string;
}

/** How deep the nesting is drawn before a tile is treated as a leaf. */
const MAX_DEPTH = 6;
/** A tile smaller than this cannot hold a header plus children worth reading, so it is not subdivided. */
const MIN_SUBDIVIDE = 18;

/**
 * Read the several shapes callers actually send.
 *
 * Verbatim from the renderer this replaces: `name`/`label`/`id` for the name,
 * `value`/`size`/`magnitude`/`weight`/`count` for the magnitude, `children`/`items`/`nodes` for the
 * nesting, a bare number as a leaf, and a bare ARRAY at the top as an unnamed container of children.
 */
export function normalizeTreeNode(o: unknown, i: number): TreeNode | null {
  if (o == null || typeof o !== "object") {
    const v = Number(o);
    return Number.isFinite(v) ? { name: `${i}`, value: Math.max(0, v) } : null;
  }
  const obj = o as Record<string, unknown>;
  const rawCh = obj.children ?? obj.items ?? obj.nodes;
  let children: TreeNode[] | undefined;
  if (Array.isArray(rawCh)) {
    const c = rawCh.map((x, ci) => normalizeTreeNode(x, ci)).filter((x): x is TreeNode => x != null);
    if (c.length) children = c;
  }
  let value = Number(obj.value ?? obj.size ?? obj.magnitude ?? obj.weight ?? obj.count);
  if (!Number.isFinite(value)) value = 0;
  return {
    name: String(obj.name ?? obj.label ?? obj.id ?? `${i}`),
    value: Math.max(0, value),
    ...(children ? { children } : {}),
  };
}

export function parseTree(data: unknown): TreeNode | null {
  if (data == null) return null;
  if (Array.isArray(data)) {
    const c = data.map((x, i) => normalizeTreeNode(x, i)).filter((x): x is TreeNode => x != null);
    return c.length ? { name: "", value: 0, children: c } : null;
  }
  return normalizeTreeNode(data, 0);
}

/** A node's magnitude: its own value at a leaf, the sum of its children otherwise. A parent's declared
 *  value never overrides what its children actually add up to — the picture would stop being additive. */
export function nodeValue(n: TreeNode): number {
  if (n.children && n.children.length) return n.children.reduce((a, c) => a + nodeValue(c), 0);
  return Math.max(0, n.value);
}

/**
 * Squarified layout of sibling values into a rect.
 *
 * Rows are grown while adding one more item improves the worst aspect ratio in the row, then flushed
 * against the short side of the remaining rect. Zero-area items are dropped rather than given a
 * degenerate tile.
 */
export function squarify(
  values: readonly number[],
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number; i: number }[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const items = values
    .map((v, i) => ({ a: v * scale, i }))
    .filter((it) => it.a > 0)
    .sort((p, q) => q.a - p.a);
  const out: { x: number; y: number; w: number; h: number; i: number }[] = [];
  let rx = x;
  let ry = y;
  let rw = w;
  let rh = h;
  const worst = (row: { a: number }[], side: number) => {
    const s = row.reduce((acc, r) => acc + r.a, 0);
    const mx = Math.max(...row.map((r) => r.a));
    const mn = Math.min(...row.map((r) => r.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const layoutRow = (row: { a: number; i: number }[]) => {
    const s = row.reduce((acc, r) => acc + r.a, 0);
    if (rw >= rh) {
      const dw = s / rh;
      let cy = ry;
      for (const it of row) {
        const ih = it.a / dw;
        out.push({ x: rx, y: cy, w: dw, h: ih, i: it.i });
        cy += ih;
      }
      rx += dw;
      rw -= dw;
    } else {
      const dh = s / rw;
      let cx = rx;
      for (const it of row) {
        const iw = it.a / dh;
        out.push({ x: cx, y: ry, w: iw, h: dh, i: it.i });
        cx += iw;
      }
      ry += dh;
      rh -= dh;
    }
  };
  let row: { a: number; i: number }[] = [];
  let idx = 0;
  while (idx < items.length) {
    const it = items[idx];
    if (!it) break;
    const side = Math.min(rw, rh) || 1;
    if (row.length === 0) {
      row.push(it);
      idx++;
      continue;
    }
    if (worst([...row, it], side) <= worst(row, side)) {
      row.push(it);
      idx++;
    } else {
      layoutRow(row);
      row = [];
    }
  }
  if (row.length) layoutRow(row);
  return out;
}

function place(node: TreeNode, x: number, y: number, w: number, h: number, depth: number, path: string, out: TreemapTile[]) {
  const leaf = !node.children || node.children.length === 0;
  out.push({ x, y, w, h, depth, name: node.name, value: nodeValue(node), leaf, path });
  if (leaf || depth >= MAX_DEPTH || w <= MIN_SUBDIVIDE || h <= MIN_SUBDIVIDE) return;
  const inset = 1.5;
  // A tile with room for a header keeps one, so a parent's name has somewhere to sit that is not on
  // top of its own children.
  const header = w > 46 && h > 30 ? 14 : 2;
  const cw = w - inset * 2;
  const ch = h - header - inset;
  if (cw <= 4 || ch <= 4) return;
  const children = node.children!;
  for (const r of squarify(children.map(nodeValue), x + inset, y + header, cw, ch)) {
    const child = children[r.i];
    if (child) place(child, r.x, r.y, r.w, r.h, depth + 1, `${path}/${r.i}`, out);
  }
}

/** The height the treemap wants for a given width, when the caller did not fix one. */
export function treemapHeight(width: number, height?: number): number {
  return height ?? Math.max(220, Math.round(width * 0.62));
}

/**
 * Every tile, parents before their children (so a child is drawn over its parent).
 *
 * Returns null when the tree has no magnitude at all — a treemap of zero is not an empty treemap, it is
 * a question the data cannot answer, and the caller shows its own "nothing to show" state.
 */
export function treemapLayout(root: TreeNode, width: number, height: number): TreemapTile[] | null {
  if (!(width > 0) || !(height > 0)) return null;
  if (nodeValue(root) <= 0) return null;
  const out: TreemapTile[] = [];
  if ((!root.name || root.name === "") && root.children) {
    // A synthetic container (a bare array at the top) has no tile of its own; its children get the box.
    const children = root.children;
    for (const r of squarify(children.map(nodeValue), 0, 0, width, height)) {
      const child = children[r.i];
      if (child) place(child, r.x, r.y, r.w, r.h, 0, `${r.i}`, out);
    }
  } else {
    place(root, 0, 0, width, height, 0, "0", out);
  }
  return out.length ? out : null;
}

/** Magnitudes as the readout renders them. Deliberately NOT the series lens's `fmtNum`: a treemap
 *  shows counts and totals, where "1200" reads better as "1.2k" but "12" must not become "12.00". */
export function fmtTreemapValue(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
  return a >= 10 ? v.toFixed(0) : v.toFixed(2);
}

export function compileTreemapScene(input: LensCompileInput): Scene2D | null {
  const root = parseTree(input.data);
  if (!root) return null;
  const { width: w, height: h } = input.extent;
  const tiles = treemapLayout(root, w, h);
  if (!tiles) return null;

  const pal = input.palette;
  const { hover, highlighted } = markedIndices(input.interaction);
  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  const nodes: SceneNode[] = [];

  tiles.forEach((p, i) => {
    const on = hover === i || highlighted.has(i);
    // Depth is the encoding: deeper tiles are more inked, so nesting reads without a second colour.
    // Clamped at 1 because an alpha above 1 is not a colour — SVG silently clamped it, a scene must not
    // be handed one at all.
    const op = Math.min(1, Math.min(0.85, 0.05 + p.depth * 0.13 + (p.leaf ? 0.08 : 0)) + (on ? 0.18 : 0));
    const children: SceneNode[] = [
      pathNode(
        `tile-${i}`,
        pathFromRect({ x: p.x, y: p.y, width: Math.max(0, p.w - 1), height: Math.max(0, p.h - 1) }),
        { fill: paint(pal, "accent", op), stroke: { paint: paint(pal, "bg"), width: 1 } },
      ),
    ];
    if (p.w > 44 && p.h > 16) {
      // The name is ellipsized against a MEASURED advance sum. The renderer estimated it as
      // `floor(width / 6)` characters, which is a fixed 6px per glyph — wrong in both directions for a
      // proportional face, so "IIIIIIIIII" was clipped early and "WWWWWWWWWW" ran over the tile.
      children.push(
        label(
          `name-${i}`,
          p.name,
          { x: p.x + 4, y: p.y + 12 },
          "left",
          "baseline",
          paint(pal, "textStrong"),
          {
            sizePx: p.depth === 0 ? 11 : 10,
            weight: p.depth === 0 && !p.leaf ? 600 : 400,
            maxWidth: Math.max(1, p.w - 8),
          },
        ),
      );
    }
    nodes.push(group(`node-${i}`, children, { label: `${p.name} · ${fmtTreemapValue(p.value)}` }));
  });

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "treemap" };
  return scene;
}

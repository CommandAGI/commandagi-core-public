/**
 * WHAT A LINK SHOWS: the linked drawing's first artboard, compiled by the page compiler (`../scene.ts`) and placed at
 * the link's `x`, `y`. The picture stays vector: a linked logo is as sharp as a drawn one at any zoom and in an SVG
 * export. Its value is a vector value whose `scene` is that picture and whose one shape is the artboard's frame (what
 * selection, hit-testing and Move read).
 *
 * The linked drawing was loaded before evaluation (`./link.ts prepareLinks`); a link whose file is not loaded has no
 * value and draws nothing.
 */
import { group, pathNode, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathFromRect } from "@commandagi/2d-core/2d/geometry";
import type { Surface2D } from "@commandagi/2d-core/image";
import { literals, type GraphNode } from "@commandagi/document/graph/types";
import { compileScene } from "../scene.js";
import type { DrawEvalCtx } from "./context.js";
import { compositeId, evaluateDrawGraph, pageSizeOf } from "./document.js";
import { linkOf, type LinkedDrawing } from "./link.js";
import type { Draw2DValue, VectorValue } from "./values.js";

/** How deep a link is drawn inside linked drawings: two drawings that link each other stop here. */
export const MAX_LINK_DEPTH = 8;

interface Compiled {
  scale: number;
  nodes: SceneNode[];
  surfaces: Record<string, Surface2D>;
  size: { w: number; h: number };
}

/** A loaded drawing compiles once per scale: every link to it, and every evaluation until it is loaded again. */
const compiled = new WeakMap<object, Compiled>();

function compileLinked(sub: LinkedDrawing, ctx: DrawEvalCtx, depth: number): Compiled {
  const hit = compiled.get(sub);
  if (hit && hit.scale === ctx.scale) return hit;
  const comp = compositeId(sub.graph);
  const rasters = sub.ctx.rasters ?? {};
  const res = evaluateDrawGraph(sub.graph, { scale: ctx.scale, sceneOnly: true, rasters, resolver: sub.ctx.resolver, compositeId: comp, linkDepth: depth + 1 });
  const scene = compileScene(sub.graph, res, comp);
  const size = pageSizeOf(sub.graph, comp);
  const surfaces: Record<string, Surface2D> = {};
  for (const [id, rv] of Object.entries(rasters)) surfaces[id] = rv.surface;
  // A link inside the linked drawing brought the pixels of its own images.
  for (const ports of Object.values(res.outputs)) {
    const v = ports?.out as Draw2DValue | undefined;
    if (v && v.kind === "vector" && v.surfaces) Object.assign(surfaces, v.surfaces);
  }
  const nodes: SceneNode[] = [
    ...(scene.background && scene.background.kind !== "none" ? [pathNode("background", pathFromRect({ x: 0, y: 0, width: size.w, height: size.h }), { fill: scene.background })] : []),
    ...scene.nodes,
  ];
  const out = { scale: ctx.scale, nodes, surfaces, size };
  compiled.set(sub, out);
  return out;
}

/**
 * `node` as a scene node of the drawing that links it: its ids under the link's (two links to one file stay two
 * pictures), and its source the link (a click inside the picture is a click on the link).
 */
function under(link: string, node: SceneNode): SceneNode {
  const base = { ...node, id: `${link}/${node.id}`, source: { domain: "draw", node: link } };
  if (node.kind === "group") return { ...base, children: node.children.map((c) => under(link, c)) } as SceneNode;
  if (node.kind === "image") return { ...base, image: { ...node.image, id: `${link}/${node.image.id}` } } as SceneNode;
  return base as SceneNode;
}

/** The value of a link node, or undefined when its drawing is not loaded. */
export function linkedValue(node: GraphNode, ctx: DrawEvalCtx): VectorValue | undefined {
  const { ref, inputs } = linkOf(node);
  const depth = ctx.linkDepth ?? 0;
  if (!ref || depth >= MAX_LINK_DEPTH) return undefined;
  const sub = ctx.resolver.get(ref, inputs) as LinkedDrawing | undefined;
  if (!sub) return undefined;
  const p = literals(node);
  const x = typeof p.x === "number" ? p.x : 0;
  const y = typeof p.y === "number" ? p.y : 0;
  const { nodes, surfaces, size } = compileLinked(sub, ctx, depth);
  const page = { x: 0, y: 0, width: size.w, height: size.h };
  return {
    kind: "vector",
    framed: true,
    shapes: [
      {
        subpaths: [{ start: { x, y }, segs: [{ to: { x: x + size.w, y } }, { to: { x: x + size.w, y: y + size.h } }, { to: { x, y: y + size.h } }], closed: true }],
      },
    ],
    scene: group(
      node.id,
      nodes.map((n) => under(node.id, n)),
      { transform: [1, 0, 0, 1, x, y], clip: pathFromRect(page), isolate: true, source: { domain: "draw", node: node.id }, ...(node.label ? { label: node.label } : {}) },
    ),
    surfaces: Object.fromEntries(Object.entries(surfaces).map(([id, s]) => [`${node.id}/${id}`, s])),
  };
}

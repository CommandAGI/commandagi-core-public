/**
 * A PAINT OR PHOTO DOCUMENT WHOSE SOURCE OF TRUTH IS CODE — a `.paint.tsx` or an `.img.tsx` (docs/formats.md § code as
 * the source of truth).
 *
 * The file runs in the sandbox and declares the bitmap editor's own graph (the SDK's `twod.ts`): the `*.doc` node,
 * its layer stack, and on each layer the chain painted or filtered onto it (a painting's filters are among its
 * strokes), each node carrying the element it came from in `meta.source`. `stackTree` says how that graph is written as code, and the shared tree write-back
 * (`@commandagi/document/code/write-back`) turns each edit into the smallest text edit: a stroke is a new `<stroke>` in
 * its layer, a new layer a new element in the stack, an opacity or an adjustment's slider rewrites one literal.
 *
 * THE SPLIT, AND WHY. What a person or an agent can read and change is code: the stack, its order, blend modes,
 * opacity, fills, gradients, adjustments and filters (numbers), and each brush stroke (its points, brush and colour:
 * a stroke is data the editor replays, never pixels). What is only pixels — an imported photograph, a scanned layer —
 * stays an image file beside the document that the code names by relative path (`src`).
 * A base64 picture in a source file is neither readable nor diffable and would make every edit to the code a
 * megabyte rewrite, so a layer whose pixels are in no file is refused here by name.
 *
 * The fields every layer carries (name, visible, opacity, blend, clip, locked) are read off the stack slot (the top
 * of a layer's chain, as the compositor reads them) and written on the layer's element. A mask (a node's `mask` port
 * wired to a layer) is a `<mask>` child of the masked node's element, holding that layer. A mask wired to a layer the
 * stack shows is `<mask of="Name" />`, naming that layer, when its name is the only one of its kind; else it is that
 * layer's own copy inside the `<mask>`.
 *
 * PURE: graphs and text in, a tree, text or a refusal out.
 */

import { isWire, literals, orderedBindings, wireOf, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { renameNodes, treeIdMap, treeMeaning, writeBackTree, type CodeFile, type CodeTree, type WriteBack } from "@commandagi/document/code/write-back";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { ElementSource } from "@commandagi/document/code/source-map";
import { NODE_ASSET_PARAM } from "@commandagi/document/package";
import { createDocument as createPaint } from "./document";
import { createDocument as createPhoto } from "./photo/document";

export type StackKind = "paint" | "photo";

const KIND = {
  paint: {
    root: "painting",
    chain: { "paint.stroke": "stroke", "paint.bucket": "bucket", "paint.gradientFill": "gradientFill", "paint.move": "move", "paint.erase": "erase", "paint.freeTransform": "freeTransform", "paint.filter": "filter" } as Record<string, string>,
    tags: { "paint.layer": "layer", "paint.fill": "fill", "paint.group": "group", "paint.text": "textLayer" } as Record<string, string>,
    what: "a paint document",
  },
  photo: { root: "photo", chain: { "photo.filter": "filter" } as Record<string, string>, tags: { "photo.raster": "raster", "photo.fill": "fill", "photo.gradient": "gradient", "photo.group": "group" } as Record<string, string>, what: "a photo" },
} as const;

const COMMON = ["name", "visible", "opacity", "blend", "clip", "locked"] as const;
const DEFAULTS: Record<string, unknown> = { name: "Layer", visible: true, opacity: 1, blend: "normal" };
const sourceOf = (n: GraphNode | undefined) => {
  const s = n?.meta?.source;
  return s && typeof s === "object" ? (s as ElementSource) : undefined;
};
/** A part of the tree that is its own layer in code as well: the same element again, with no node or written
 *  element of its own (a shared layer written a second time inside a `<mask>`). */
const copyOf = ({ id: _id, source: _source, ...rest }: CodeTree): CodeTree => ({ ...rest, children: rest.children.map(copyOf) });
const num = (n: unknown) => (typeof n === "number" ? n : 0);

/** A stroke's points as the code writes them: `[x, y, pressure, t]`, with tilt `[x, y, pressure, t, tiltX, tiltY]`. */
export function pointTuples(points: readonly Record<string, unknown>[]): number[][] {
  return points.map((p) =>
    p.tiltX !== undefined || p.tiltY !== undefined
      ? [num(p.x), num(p.y), num(p.pressure), num(p.t), num(p.tiltX), num(p.tiltY)]
      : [num(p.x), num(p.y), num(p.pressure), num(p.t)],
  );
}

/**
 * A paint or photo document as the elements its code writes (the root is `<painting>` or `<photo>`). `unfiled`: the
 * layers whose pixels the editor holds and no file does (a picture placed in the editor), which code cannot say.
 */
export function stackTree(graph: OpGraph, kind: StackKind, unfiled: ReadonlySet<string> = new Set()): CodeTree {
  const k = KIND[kind];
  const doc = Object.values(graph.nodes).find((n) => n.type === `${kind}.doc`);
  if (!doc) throw new Error(`not ${k.what}: no ${kind}.doc node`);
  const own = (n: GraphNode, skip: readonly string[]) => {
    const out: Record<string, unknown> = {};
    let wired: string | undefined;
    for (const [key, v] of Object.entries(n.inputs)) {
      if (v === undefined || skip.includes(key) || key === "layers" || key.startsWith("layers.") || key === "src" || key === "fx" || key === "maskEnabled") continue;
      if (isWire(v)) {
        // A mask is the <mask> child (maskTree); any other wire has no attribute.
        if (key !== "mask") wired ??= `${String(literals(n).name ?? n.id)}'s ${key} is wired in the graph; code writes it as a literal`;
        continue;
      }
      out[key] = v;
    }
    return { attrs: out, wired };
  };
  // A node's mask: the one layer its `mask` port is wired to, written as a <mask> child holding that layer.
  // A mask wired to a layer the stack shows is `<mask of="Name" />` when that layer is a slot of the stack with a
  // name no other slot has (the name is what the code resolves); otherwise it is that layer's OWN COPY inside the
  // <mask>: the masked node keeps the layer it shows, and the mask holds a layer of its own that only hides by its
  // brightness. The copy carries no element of its own, so an edit to the shared layer is written once.
  const maskTree = (n: GraphNode, of: string, copying: ReadonlySet<string> = new Set()): CodeTree[] => {
    const w = wireOf(n, "mask");
    if (!w || !graph.nodes[w.node]) return [];
    const at = (n.meta?.sources as Record<string, unknown> | undefined)?.mask;
    const shared = inStack().has(w.node);
    const enabled = literals(n).maskEnabled === false ? false : undefined;
    const attrs: Record<string, unknown> = { enabled };
    const circle = shared && leadsBack(w.node);
    if (circle || (shared && copying.has(w.node)))
      return [{ tag: "mask", attrs, children: [], unwritable: `${of}'s mask goes round in a circle: ${String(literals(n).name ?? n.id)} masks a layer whose mask leads back to it`, label: `${of}'s mask` }];
    const name = shared ? slotName(w.node) : undefined;
    if (name !== undefined) attrs.of = name;
    return [
      {
        tag: "mask",
        attrs,
        children: name !== undefined ? [] : [shared ? copyOf(slot(w.node, new Set([...copying, w.node]))) : slot(w.node)],
        ...(at && typeof at === "object" ? { source: at as ElementSource } : {}),
        label: `${of}'s mask`,
      },
    ];
  };
  /** Does a mask under this stack node lead back to it (a layer masks a layer whose mask is the first again)? */
  const leadsBack = (start: string): boolean => {
    const seen = new Set<string>();
    const walk = (id: string): boolean => {
      let n = graph.nodes[id];
      while (n) {
        const m = wireOf(n, "mask");
        if (m && graph.nodes[m.node]) {
          if (m.node === start) return true;
          if (!seen.has(m.node)) {
            seen.add(m.node);
            if (walk(m.node)) return true;
          }
        }
        if (n.type === `${kind}.group`) for (const b of orderedBindings(n, "layers")) if (b?.node && !seen.has(b.node) && (seen.add(b.node), walk(b.node))) return true;
        const down = n.type in k.chain ? wireOf(n, "src") : undefined;
        n = down ? graph.nodes[down.node] : undefined;
      }
      return false;
    };
    return walk(start);
  };
  let slotNames: Map<string, string[]> | undefined;
  /** The name a `<mask of>` writes for this node: it is a slot of the stack (a chain's top or a layer) whose layer name no other slot has. */
  const slotName = (id: string): string | undefined => {
    if (!slotNames) {
      const names = new Map<string, string[]>();
      slotNames = names;
      const visit = (owner: GraphNode) => {
        for (const b of orderedBindings(owner, "layers")) {
          const top = b?.node ? graph.nodes[b.node] : undefined;
          if (!top) continue;
          let base = top;
          while (base.type in k.chain) {
            const down = wireOf(base, "src");
            const next = down && graph.nodes[down.node];
            if (!next) break;
            base = next;
          }
          const name = literals(top).name ?? literals(base).name;
          if (typeof name === "string") names.set(name, [...(names.get(name) ?? []), top.id]);
          if (base.type === `${kind}.group`) visit(base);
        }
      };
      visit(doc);
    }
    for (const [name, ids] of slotNames) if (ids.length === 1 && ids[0] === id) return name;
    return undefined;
  };
  // A layer's styles: one <fx> holding a tag per style (`fx` is data on the node; where each was written is in
  // `meta.sources`, `fx` and `fx.<i>`).
  const fxTree = (n: GraphNode, of: string): CodeTree[] => {
    const fx = literals(n).fx;
    if (!Array.isArray(fx) || !fx.length) return [];
    const at = (n.meta?.sources ?? {}) as Record<string, unknown>;
    const src = (k: string) => (at[k] && typeof at[k] === "object" ? { source: at[k] as ElementSource } : {});
    return [
      {
        tag: "fx",
        attrs: {},
        children: (fx as Record<string, unknown>[]).map(({ type, ...fields }, i) => ({ tag: String(type), attrs: fields, children: [], ...src(`fx.${i}`), label: `the ${String(type)} of ${of}` })),
        ...src("fx"),
        label: `${of}'s styles`,
      },
    ];
  };
  let stacked: Set<string> | undefined;
  /** Every node a stack shows: each slot, its chain, and what a group holds. */
  const inStack = (): Set<string> => {
    if (stacked) return stacked;
    stacked = new Set();
    const visit = (owner: GraphNode) => {
      for (const b of orderedBindings(owner, "layers")) {
        let n = b?.node ? graph.nodes[b.node] : undefined;
        while (n && !stacked!.has(n.id)) {
          stacked!.add(n.id);
          if (n.type === `${kind}.group`) visit(n);
          const down = n.type in k.chain ? wireOf(n, "src") : undefined;
          n = down ? graph.nodes[down.node] : undefined;
        }
      }
    };
    visit(doc);
    return stacked;
  };
  const stack = (owner: GraphNode, copying: ReadonlySet<string> = new Set()): CodeTree[] =>
    orderedBindings(owner, "layers")
      .map((b) => b?.node)
      .filter((id): id is string => !!id && !!graph.nodes[id])
      .map((id) => slotTree(id, copying));
  function slot(slotId: string, copying: ReadonlySet<string> = new Set()): CodeTree {
    return slotTree(slotId, copying);
  }
  function slotTree(slotId: string, copying: ReadonlySet<string>): CodeTree {
    // The chain under the slot, from its base up.
    const chain: GraphNode[] = [];
    let base = graph.nodes[slotId]!;
    while (base.type in k.chain) {
      chain.unshift(base);
      const down = wireOf(base, "src");
      const next = down && graph.nodes[down.node];
      if (!next) break;
      base = next;
    }
    const top = graph.nodes[slotId]!;
    const label = String(literals(base).name ?? base.id);
    let tag = k.tags[base.type];
    const { attrs, wired } = own(base, [NODE_ASSET_PARAM, "adjustment"]);
    let unwritable = wired;
    if (base.type === `${kind}.adjust`) {
      const { type, ...fields } = (literals(base).adjustment ?? {}) as Record<string, unknown>;
      tag = String(type);
      Object.assign(attrs, fields);
    }
    // A shape layer is its shape's tag (`<rect>`, `<ellipse>`, `<polygon>`, `<line>`).
    if (base.type === "paint.shape") {
      tag = String(attrs.shape);
      delete attrs.shape;
    }
    if (!tag) unwritable = `${label} (a ${base.type}) is not written into code yet`;
    const asset = literals(base)[NODE_ASSET_PARAM] as { kind?: string; $file?: string } | undefined;
    if (asset) {
      if (asset.kind === "file" && asset.$file) attrs.src = asset.$file;
      else unwritable ??= `${label}'s pixels come from ${asset.kind === "url" ? "a URL" : "no file"}; code names an image file (src)`;
    } else if (unfiled.has(base.id))
      unwritable ??= `${label} holds pixels that are in no file yet; a document in code names its layer's image file (src="…png"), never the pixels`;
    if (top !== base)
      for (const c of COMMON) {
        const v = literals(top)[c];
        if (v !== undefined && JSON.stringify(v) !== JSON.stringify(attrs[c] ?? DEFAULTS[c])) attrs[c] = v;
      }
    const members: CodeTree[] = chain.map((m) => {
      const mine = own(m, [...COMMON]);
      let mt = k.chain[m.type]!, ma = mine.attrs;
      if (kind === "paint" && Array.isArray(ma.points)) ma = { ...ma, points: pointTuples(ma.points as Record<string, unknown>[]) };
      // A filter is its type's tag (`<gaussianBlur>`), its fields the attributes.
      if (m.type === `${kind}.filter`) {
        const { type, ...fields } = (literals(m).filter ?? {}) as Record<string, unknown>;
        mt = String(type);
        ma = fields;
      }
      return {
        id: m.id,
        tag: mt,
        attrs: ma,
        children: maskTree(m, `the ${mt} on ${label}`, copying),
        ...(sourceOf(m) ? { source: sourceOf(m) } : {}),
        ...(mine.wired ? { unwritable: mine.wired } : {}),
        label: `the ${mt} on ${label}`,
      };
    });
    return {
      id: base.id,
      tag: tag ?? base.type,
      attrs,
      children: [...(base.type === `${kind}.group` ? stack(base, copying) : []), ...fxTree(base, label), ...maskTree(base, label, copying), ...members],
      ...(sourceOf(base) ? { source: sourceOf(base) } : {}),
      ...(unwritable ? { unwritable } : {}),
      label,
    };
  }
  return {
    id: doc.id,
    tag: k.root,
    attrs: own(doc, []).attrs,
    children: stack(doc),
    ...(sourceOf(doc) ? { source: sourceOf(doc) } : {}),
    label: `the <${k.root}>`,
  };
}

/** What a paint or photo document means as code (ids left out). */
export function stackMeaning(graph: OpGraph, kind: StackKind): string {
  return treeMeaning(stackTree(graph, kind));
}

/** What an empty `.paint.tsx` / `.img.tsx` shows: a blank canvas with no layers. */
export function emptyStack(kind: StackKind, name: string): OpGraph {
  const g = kind === "paint" ? createPaint({ name }) : createPhoto({ name });
  return { ...g, id: `${kind}:${name}` };
}

/** The file's text with the edit `before` → `after` written into it, or why it cannot be. */
export function writeBackStack(
  text: string,
  kind: StackKind,
  before: OpGraph,
  after: OpGraph,
  name: string,
  unfiled: ReadonlySet<string> = new Set(),
  file: CodeFile = {},
): WriteBack {
  const what = kind === "paint" ? "a paint document in code. The paint editor" : "a photo in code. The photo editor";
  return writeBackTree(text, stackTree(before, kind), stackTree(after, kind, unfiled), {
    language: file.language,
    map: file.map ?? before.meta?.sourceMap,
    signatures: SIGNATURES.twod,
    module: "twod",
    comment: [`${name}: ${what} writes each edit to this file; edit it here as well.`],
  });
}

/** The file's run with the ids of the edited graph's nodes in the same places, so the view keeps its selection. */
export function adoptStackIds(evaluated: OpGraph, edited: OpGraph, kind: StackKind): OpGraph {
  return renameNodes(evaluated, treeIdMap(stackTree(evaluated, kind), stackTree(edited, kind)));
}

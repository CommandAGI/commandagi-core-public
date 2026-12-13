/**
 * A NEST WHOSE SOURCE OF TRUTH IS CODE — a `.nest.tsx` (docs/formats.md § code as the source of truth).
 *
 * The file runs in the sandbox and declares a nest as nodes (the SDK's `twod.ts`): the `nest` root, its `<sheet>`,
 * `<stock>` and `<options>`, one node per `<part>` and one per `<engrave>`, each carrying its element in `meta.source`. The nesting mode
 * edits a `NestDoc` (`@commandagi/fab/nest/doc`), so this file turns the declared graph into that document
 * (`nestDocOf`, checked by the nest document's own reader, so a file says no more and no less than the model holds) and
 * the document back into the same graph (`nestGraph`). The shared tree write-back then writes each edit as the
 * smallest text edit: a sheet size or a spacing rewrites one literal, an imported part is a new `<part>`, a removed
 * one loses its lines.
 *
 * The layout is not code: it is the answer, recomputed from these inputs.
 *
 * PURE: graphs, documents and text in, a tree, text or a refusal out.
 */

import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { connectedBindings, literals, wireOf } from "@commandagi/document/graph";
import { treeMeaning, writeBackTree, type CodeFile, type CodeTree, type WriteBack } from "@commandagi/document/code/write-back";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { ElementSource } from "@commandagi/document/code/source-map";
import { readNestDoc, type NestDoc } from "@commandagi/fab/nest/doc";

const ONE = ["sheet", "stock", "options"] as const;

/** The document a nest's graph declares, read by the nest document's reader (its refusals are the code's). */
export function nestDocOf(graph: OpGraph): NestDoc {
  const root = graph.nodes.nest;
  if (!root || root.type !== "nest.doc") throw new Error("not a nest: no nest.doc node");
  const one = (k: (typeof ONE)[number]) => {
    const w = wireOf(root, k);
    return w ? literals(graph.nodes[w.node]) : undefined;
  };
  const r = literals(root);
  return readNestDoc({
      sheet: one("sheet"),
      stock: one("stock"),
      options: one("options"),
      overrides: r.overrides ?? {},
      safeZMm: r.safeZMm,
      parts: connectedBindings(root, "parts").map((b) => {
        const n = graph.nodes[b.node]!;
        return { id: n.id, ...(n.label !== undefined ? { label: n.label } : {}), ...literals(n) };
      }),
      engraves: connectedBindings(root, "engraves").map((b) => {
        const n = graph.nodes[b.node]!;
        return { id: n.id, ...literals(n) };
      }),
  });
}

/** A nest's document as the graph its code declares (the ids the SDK gives). `sources`: the meta of a run, by id. */
export function nestGraph(doc: NestDoc, sources?: OpGraph): OpGraph {
  const meta = (id: string) => sources?.nodes[id]?.meta;
  const node = (id: string, type: string, inputs: Record<string, unknown>, label?: string): GraphNode => ({
    id,
    type,
    ...(label !== undefined ? { label } : {}),
    inputs,
    ...(meta(id) ? { meta: meta(id) } : {}),
  });
  const nodes: Record<string, GraphNode> = {
    "nest.sheet": node("nest.sheet", "nest.sheet", { ...doc.sheet }),
    "nest.stock": node("nest.stock", "nest.stock", { ...doc.stock }),
    "nest.options": node("nest.options", "nest.options", { ...doc.options }),
  };
  for (const { id, label, ...rest } of doc.parts) nodes[id] = node(id, "nest.part", { ...rest }, label);
  const engraves = doc.engraves ?? [];
  for (const { id, ...rest } of engraves) nodes[id] = node(id, "nest.engrave", { ...rest });
  const overrides = Object.values(doc.overrides).some((t) => t && Object.keys(t).length) ? { overrides: doc.overrides } : {};
  nodes.nest = node("nest", "nest.doc", {
    safeZMm: doc.safeZMm,
    ...overrides,
    ...Object.fromEntries(ONE.map((k) => [k, { wire: { node: `nest.${k}`, port: "out" } }])),
    ...Object.fromEntries(doc.parts.map((p, i) => [`parts.${i + 1}`, { wire: { node: p.id, port: "out" } }])),
    ...Object.fromEntries(engraves.map((e, i) => [`engraves.${i + 1}`, { wire: { node: e.id, port: "out" } }])),
  });
  return { id: sources?.id ?? "nest", nodes, outputs: ["nest"], meta: { domain: "nest", ...(sources?.meta ?? {}) } };
}

const sourceOf = (n: GraphNode | undefined) => {
  const s = n?.meta?.source;
  return s && typeof s === "object" ? (s as ElementSource) : undefined;
};

/** A nest as the elements its code writes. Read it from `nestGraph` of a document, so both sides say it alike. */
export function nestTree(graph: OpGraph): CodeTree {
  const root = graph.nodes.nest!;
  const el = (n: GraphNode, tag: string, attrs: Record<string, unknown>): CodeTree => ({
    id: n.id,
    tag,
    attrs,
    children: [],
    ...(sourceOf(n) ? { source: sourceOf(n) } : {}),
    label: tag === "part" ? `part ${n.label ?? n.id}` : tag === "engrave" ? `engrave ${n.id}` : `the <${tag}>`,
  });
  const r = literals(root);
  return {
    ...el(root, "nest", { safeZMm: r.safeZMm, ...(r.overrides !== undefined ? { overrides: r.overrides } : {}) }),
    children: [
      ...ONE.map((k) => {
        const n = graph.nodes[wireOf(root, k)!.node]!;
        return el(n, k, literals(n));
      }),
      ...connectedBindings(root, "parts").map((b) => {
        const n = graph.nodes[b.node]!;
        return el(n, "part", { id: n.id, ...(n.label !== undefined ? { label: n.label } : {}), ...literals(n) });
      }),
      ...connectedBindings(root, "engraves").map((b) => {
        const n = graph.nodes[b.node]!;
        return el(n, "engrave", { id: n.id, ...literals(n) });
      }),
    ],
  };
}

/** The nest a file's run declares, said the way the nesting mode says it (so an edit compares like with like). */
export function declaredNest(evaluated: OpGraph): { doc: NestDoc; graph: OpGraph } {
  const doc = nestDocOf(evaluated);
  return { doc, graph: nestGraph(doc, evaluated) };
}

/** What a nest's graph means as code (ids left out). */
export function nestMeaning(graph: OpGraph): string {
  return treeMeaning(nestTree(graph));
}

/** The file's text with the edit written into it: `before` is the declared nest (`declaredNest`), `after` the edited one (`nestGraph`). */
export function writeBackNest(text: string, before: OpGraph, after: OpGraph, name: string, file: CodeFile = {}): WriteBack {
  return writeBackTree(text, nestTree(before), nestTree(after), {
    language: file.language,
    map: file.map ?? before.meta?.sourceMap,
    signatures: SIGNATURES.twod,
    module: "twod",
    comment: [`${name}: a nest in code. The nesting mode writes each edit to this file; edit it here as well.`],
  });
}

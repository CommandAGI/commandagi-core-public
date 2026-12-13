// THE STAGE GRAPH → NODE-DOCK PROJECTION — the second half of the 3D op-graph the dock renders.
//
// `./opgraph-projection.ts` projects the feature tree: one node per feature, refs as bindings, and it
// stops where the geometry does. This module continues that DAG. It appends the document's STAGE GRAPH
// (`../../model/stage-graph`) to the same `OpGraph`, so a user reading the bottom pane sees one
// uninterrupted flow:
//
//     sketch → extrude → fillet ─┐
//     cylinder ──────────────────┴→ [ Group ] → [ Resolution ] → [ Assembly ] → [ Contact ] → [ Output ]
//
// ONE TRANSLATION happens here and nowhere else: a `group` node stores its members as a `features: Id[]`
// PARAM, but the dock must show them as WIRES. So the projection lifts `params.features` into `inputs.in`
// bindings on the way out, and {@link applyStageEdit} lowers those bindings back into the param on the
// way in. Bindings that point at a stage node stay bindings (a group of groups). That is why dragging a
// body's output into a Collisions block does the obvious thing — the wire IS the membership.
//
// Pure: no DOM, no kernel. The feature doc + `doc.graph` remain the single source of truth; this is a
// projection of them, never a store.

import {
  isWire,
  literals,
  parseVariadicPortId,
  wiresInto,
  type GraphNode,
  type OpDef,
  type OpGraph,
  type OpRegistry,
  type PortBinding,
} from "@commandagi/document/graph";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import {
  STAGE_REGISTRY,
  bundleSummary,
  stageInputs,
  type GroupParams,
  type StageCtx,
} from "@commandagi/document/stage";
import { documentStageCtx, documentStageGraph } from "@commandagi/3d-core/stage-graph";

/**
 * DERIVED from the stage registry, never listed here.
 *
 * This was a hand-written array, and it drifted the moment the domain gained `code` and `router` nodes:
 * the dock stopped recognising them as stage nodes, so `applyStageEdit` would have treated an authored
 * code node as a feature and dropped it. The registry is the one place that knows which types the stage
 * domain owns, so asking it is the only way this cannot happen again.
 */
export const STAGE_NODE_TYPES: ReadonlySet<string> = new Set(
  STAGE_REGISTRY.list().map((def) => def.type),
);

export function isStageNode(node: GraphNode | undefined): boolean {
  return !!node && STAGE_NODE_TYPES.has(node.type);
}

/** Horizontal slot width, matching the feature projection's so the two halves line up. */
const SLOT = 200;
/** A visible gutter between the last feature column and the first stage column. */
const GUTTER = 1.5;

function bind(node: string): PortBinding {
  return { node, port: "out" };
}

/**
 * The label the dock DISPLAYS for a stage node: the authored label plus the size of the bundle leaving it.
 *
 * ONE definition, used by both halves of the round-trip. {@link mergeStageNodes} renders it; `applyStageEdit`
 * re-renders it from the same authored inputs (`meta.baseLabel` + `meta.members`, both of which it carries)
 * and compares — an exact identity check against the string the projection itself produced, which is how it
 * tells "the projection decorated this" from "the user renamed it". Parsing the count back out of the string
 * would mangle a label a user happened to end with the same shape, which is why that is not done anywhere.
 */
function decorateLabel(label: string, members: number): string {
  return members > 0 ? `${label} · ${members}` : label;
}

/**
 * Append the document's stage graph to a feature-projected `OpGraph`. Group membership is lifted from
 * `params.features` into visible `in` bindings; every other node is copied verbatim. Stage nodes are laid
 * out to the RIGHT of the last feature column, and the merged graph's terminal `outputs` become the stage
 * graph's `output` nodes — geometry that reaches no output does not leave the document.
 *
 * A stage node whose id collides with a feature id is skipped rather than silently shadowing the feature.
 */
export function mergeStageNodes(graph: OpGraph, doc: ThreeDDocument): OpGraph {
  const stage = documentStageGraph(doc);
  const baseX = (Object.keys(doc.features).length + GUTTER) * SLOT;
  const nodes: Record<string, GraphNode> = { ...graph.nodes };
  // Evaluate once so the dock can show what each wire actually carries, and so an unsatisfiable route
  // reaches the node box as an error rather than living only in the tests.
  const summary = bundleSummary(stage, stageCtx(doc));

  for (const [id, node] of Object.entries(stage.nodes)) {
    if (nodes[id]) continue; // a feature already owns this id — never shadow it.
    const inputs: GraphNode["inputs"] = { ...node.inputs };
    if (node.type === "group") {
      const p = literals(node) as GroupParams;
      const authored = p.features ?? [];
      // Only a feature that HAS a node can be drawn as a wire. A feature id with no projected node is a
      // real situation (the feature half may filter it out for its own reasons), and it is still authored
      // membership — so it stays in `params.features` instead of being dropped. Deleting the param
      // outright would have deleted those ids from the document on the next lowering: with SOME of a
      // group's features projectable and some not, the unprojectable ones vanished permanently.
      // `applyStageEdit` unions the wires back together with whatever is left in the param.
      const wired = authored.filter((f) => !!graph.nodes[f]);
      if (wired.length) {
        const unwired = authored.filter((f) => !graph.nodes[f]);
        const all = [...wiresInto(node, "in"), ...wired.map(bind)];
        for (const k of Object.keys(inputs)) if (parseVariadicPortId(k)?.set === "in") delete inputs[k];
        Object.assign(inputs, stageInputs({ in: all }));
        if (unwired.length) inputs.features = unwired;
        else delete inputs.features;
      }
    }
    const x = typeof node.meta?.x === "number" ? node.meta.x : 0;
    const info = summary[id];
    nodes[id] = {
      ...node,
      inputs,
      // A bundle carrying 117 structures renders identically to one carrying nothing, so the count goes
      // in the label where it is readable at a glance. The authored label is kept verbatim in `meta` so
      // `applyStageEdit` can restore it exactly when the user has not touched it — see {@link decorateLabel}.
      ...(node.label ? { label: decorateLabel(node.label, info?.members ?? 0) } : {}),
      ...(info?.error ? { error: info.error } : {}),
      // A router-GATED node renders muted, like an authored one — that is what "visibly present and
      // switched off" has to look like. The AUTHORED value is stashed so `applyStageEdit` restores it:
      // the two are different facts, and writing a routing decision back onto the document would turn a
      // rule the router re-evaluates every time into a mute the user has to undo by hand.
      ...(info?.disabled || node.disabled ? { disabled: true } : {}),
      meta: {
        ...node.meta,
        x: baseX + x,
        category: node.type === "output" ? "output" : "stage",
        ...(info ? { members: info.members } : {}),
        ...(info?.representations ? { representations: info.representations } : {}),
        ...(typeof info?.governed === "number" ? { governed: info.governed } : {}),
        ...(info?.disabled ? { gated: true } : {}),
        authoredDisabled: !!node.disabled,
        ...(node.label ? { baseLabel: node.label } : {}),
      },
    };
  }

  const outputs = Object.values(stage.nodes)
    .filter((n) => n.type === "output")
    .map((n) => n.id)
    .filter((id) => !!nodes[id]);

  return { ...graph, nodes, outputs: outputs.length ? outputs : graph.outputs };
}

/**
 * Register the stage node types into the 3D dock registry so the add-menu offers them and the node boxes
 * render their ports. The stage `OpDef`s carry a real `evaluate` (bundles genuinely compute), but the
 * dock evaluates the FEATURE half with a no-op context, so these are registered for their PORTS and
 * categories; `documentStagePlan` is what actually runs them.
 */
export function registerStageOps(registry: OpRegistry): void {
  for (const def of STAGE_REGISTRY.list()) {
    registry.register(def as unknown as OpDef<unknown>);
  }
}

/**
 * Lower an edited merged graph's stage half back onto `doc.graph` — the mirror of {@link mergeStageNodes}.
 *
 * Group `in` bindings are split: those pointing at a FEATURE node become `params.features` again, those
 * pointing at a stage node stay bindings, and feature ids the projection could not draw as wires are
 * unioned back in from the param. Node params, labels (including RENAMES), disabled flags, additions and
 * removals all round-trip; positions are stripped of the projection's x offset so a re-project is idempotent.
 *
 * Returns the same document when the stage half is unchanged, so a document with no authored routing is
 * not given one just by opening the dock.
 */
export function applyStageEdit(
  doc: ThreeDDocument,
  before: OpGraph,
  after: OpGraph,
): ThreeDDocument {
  const baseX = (Object.keys(doc.features).length + GUTTER) * SLOT;
  const isFeature = (id: string): boolean => !!doc.features[id];

  const lower = (graph: OpGraph): Record<string, GraphNode> => {
    const out: Record<string, GraphNode> = {};
    for (const [id, node] of Object.entries(graph.nodes)) {
      if (!isStageNode(node)) continue;
      // Wires to FEATURE nodes are the projection's drawing of group membership; they are lowered to the
      // `features` literal below and never reach `doc.graph`. Channel sets are rebuilt without them.
      const inputs: GraphNode["inputs"] = {};
      const sets = new Map<string, PortBinding[]>();
      for (const [port, value] of Object.entries(node.inputs)) {
        const set = parseVariadicPortId(port)?.set;
        if (set !== undefined) {
          if (!sets.has(set)) sets.set(set, []);
          if (isWire(value) && !isFeature(value.wire.node)) sets.get(set)!.push(value.wire);
          continue;
        }
        if (isWire(value) && isFeature(value.wire.node)) continue;
        inputs[port] = value;
      }
      for (const [set, list] of sets) Object.assign(inputs, stageInputs({ [set]: list }));
      if (node.type === "group") {
        const wired = wiresInto(node, "in")
          .filter((b) => isFeature(b.node))
          .map((b) => b.node);
        // The wires are only the membership the projection could DRAW. `mergeStageNodes` leaves feature
        // ids with no projected node in the param, so they are unioned back in here — otherwise a group
        // whose feature list was only partly projectable would lose the rest on every edit. Order
        // normalizes to wired-then-residual, which is stable under re-projection.
        const residual = ((literals(node) as GroupParams).features ?? []).filter(
          (f) => !wired.includes(f),
        );
        inputs.features = [...wired, ...residual];
      }
      // Strip everything the projection ADDED for display: the count suffix on the label, the evaluated
      // error, the member count, and the x offset. What lands on `doc.graph` is authored state only, so a
      // projection is exactly invertible.
      const x = typeof node.meta?.x === "number" ? node.meta.x - baseX : 0;
      const meta = { ...node.meta, x };
      const shown = typeof node.meta?.members === "number" ? node.meta.members : 0;
      for (const key of [
        "members",
        "representations",
        "governed",
        "gated",
        "baseLabel",
        "authoredDisabled",
      ]) {
        delete (meta as Record<string, unknown>)[key];
      }
      const baseLabel = node.meta?.baseLabel;
      // Restore the authored label ONLY when the label still reads exactly as this projection rendered
      // it. Restoring unconditionally overwrote a RENAME with the stale projection-time value — and since
      // that made the lowered node identical to the one before the edit, the whole edit was discarded and
      // renaming a stage node did nothing at all. Anything else is the user's text and is kept verbatim.
      const authored =
        typeof baseLabel === "string" && node.label === decorateLabel(baseLabel, shown)
          ? baseLabel
          : undefined;
      // `disabled` is TWO facts wearing one field: a mute the user authored, and a router's decision to
      // gate this node. The projection shows both as muted; only the authored one may be written back.
      // Lowering a routing decision would freeze a rule the router re-evaluates into a manual mute.
      const { error: _dropped, disabled: _shown, ...rest } = node;
      const authoredDisabled = node.meta?.authoredDisabled === true;
      out[id] = {
        ...rest,
        inputs,
        ...(authoredDisabled ? { disabled: true } : {}),
        ...(authored !== undefined ? { label: authored } : {}),
        meta,
      };
    }
    return out;
  };

  const nextNodes = lower(after);
  if (JSON.stringify(nextNodes) === JSON.stringify(lower(before))) return doc;

  const outputs = Object.values(nextNodes)
    .filter((n) => n.type === "output")
    .map((n) => n.id);
  return {
    ...doc,
    graph: {
      id: doc.graph?.id ?? `stage:${doc.id}`,
      nodes: nextNodes,
      outputs,
      meta: { ...(doc.graph?.meta ?? {}), domain: "stage" },
    },
  };
}

/** The evaluation context a stage-aware dock evaluate needs. */
export function stageCtx(doc: ThreeDDocument): StageCtx {
  return documentStageCtx(doc);
}

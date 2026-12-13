// GRAPH INPUTS — a graph's own inputs, so a parametric asset is just a graph with inputs.
//
// A graph input is a node of the built-in `input` op. Its id is the input's NAME; its `value` port holds
// the default; `unit`, `min`, `max`, `step` and `comment` are ports like any other setting. Whatever it
// drives is wired from its `value` output, with the same wires everything else uses — there is no third
// value mechanism beside literals and wires.
//
// A wire takes a whole port. A SETTING INSIDE an object-valued port (a synth's `spec.transpose`, a box's
// `size.2`) is written on the input node instead, in its `drives` port: `[{ target, field }]`, a dot path
// (`./drives.ts`). Evaluation writes the input's value into that field before the target runs.
//
// A graph with inputs used INSIDE another graph is a node whose ports are those inputs (see
// `./instance.ts`): the outer node's port `width` (a literal, or a wire) becomes the inner graph's
// `width` input value for that evaluation.
//
// `createOpRegistry()` registers {@link graphInputDef} in every registry, so every domain's palette offers
// it and every evaluation understands it.

import type { OpDef } from "./registry.js";
import { isWire, literalOf, type GraphNode, type OpGraph } from "./types.js";
import { drivesOf, withField } from "./drives.js";

/** The op type of a graph input node. */
export const GRAPH_INPUT_OP = "input";

/** A graph input as a reader sees it: the input node's id is its name. */
export interface GraphInput {
  name: string;
  /** The default value (the node's `value` literal). */
  value: unknown;
  unit?: string;
  comment?: string;
  min?: number;
  max?: number;
  step?: number;
}

/** The built-in `input` op every registry carries: it outputs its `value`. */
export const graphInputDef: OpDef<any> = {
  type: GRAPH_INPUT_OP,
  category: "graph",
  inputs: [],
  outputs: [{ id: "value", name: "Value", type: "any" }],
  inputSpec: {
    value: { type: "json", default: 0, label: "Value", doc: "the input's value when nothing overrides it" },
    drives: {
      type: "json",
      default: [],
      label: "Drives",
      doc: "the fields inside a port this input gives its value to, by dot path ([{ target, field }])",
      optional: true,
    },
    unit: { type: "string", default: "", label: "Unit", optional: true },
    min: { type: "number", default: 0, label: "Min", optional: true },
    max: { type: "number", default: 0, label: "Max", optional: true },
    step: { type: "number", default: 0, label: "Step", optional: true },
    comment: { type: "string", default: "", label: "Comment", optional: true },
  },
  evaluate: (_node, inputs) => ({ value: inputs.value }),
};

/** Whether a node is a graph input. */
export function isGraphInput(node: GraphNode | undefined): boolean {
  return node?.type === GRAPH_INPUT_OP;
}

/** A graph input node named `name` with default `value`. */
export function makeGraphInput(
  name: string,
  value: unknown,
  opts: Omit<GraphInput, "name" | "value"> = {},
): GraphNode {
  const inputs: Record<string, unknown> = { value };
  for (const k of ["unit", "comment", "min", "max", "step"] as const)
    if (opts[k] !== undefined) inputs[k] = opts[k];
  return { id: name, type: GRAPH_INPUT_OP, label: name, inputs };
}

/** The graph's inputs, in node order. */
export function graphInputs(graph: OpGraph | undefined): GraphInput[] {
  const out: GraphInput[] = [];
  for (const node of Object.values(graph?.nodes ?? {})) {
    if (!isGraphInput(node)) continue;
    const g: GraphInput = { name: node.id, value: literalOf(node, "value") };
    const unit = literalOf(node, "unit");
    const comment = literalOf(node, "comment");
    if (typeof unit === "string" && unit) g.unit = unit;
    if (typeof comment === "string" && comment) g.comment = comment;
    for (const k of ["min", "max", "step"] as const) {
      const v = literalOf(node, k);
      if (typeof v === "number" && Number.isFinite(v)) g[k] = v;
    }
    out.push(g);
  }
  return out;
}

/** Add (or replace) a graph input node. */
export function upsertGraphInput(
  graph: OpGraph,
  name: string,
  value: unknown,
  opts: Omit<GraphInput, "name" | "value"> = {},
): OpGraph {
  const prev = graph.nodes[name];
  if (prev && !isGraphInput(prev)) {
    throw new Error(`upsertGraphInput: "${name}" is already a ${prev.type} node in graph "${graph.id}"`);
  }
  const node = makeGraphInput(name, value, opts);
  return { ...graph, nodes: { ...graph.nodes, [name]: prev ? { ...prev, inputs: { ...prev.inputs, ...node.inputs } } : node } };
}

/** Set a graph input's value. No-op when there is no such input. */
export function setGraphInputValue(graph: OpGraph, name: string, value: unknown): OpGraph {
  const node = graph.nodes[name];
  if (!isGraphInput(node)) return graph;
  const prev = node!.inputs.value;
  const next = isWire(prev) ? { ...prev, value } : value;
  return { ...graph, nodes: { ...graph.nodes, [name]: { ...node!, inputs: { ...node!.inputs, value: next } } } };
}

/** The graph's inputs whose value is a finite number — what a numeric parameters panel edits. */
export function numericGraphInputs(graph: OpGraph | undefined): (GraphInput & { value: number })[] {
  return graphInputs(graph).filter(
    (i): i is GraphInput & { value: number } => typeof i.value === "number" && Number.isFinite(i.value),
  );
}

/**
 * The graph with every port wired straight from a graph input holding that input's value as a LITERAL
 * (the wire dropped), and the input nodes themselves kept. For a PROJECTION that reads literals without
 * evaluating (a timeline built from a graph), so a value an input drives is what the projection sees.
 * `values` override the inputs' defaults first. Evaluation needs none of this — it follows the wires.
 */
export function bakeGraphInputs(graph: OpGraph, values?: Record<string, unknown>): OpGraph {
  const g = withInputValues(graph, values);
  const inputValue = new Map<string, unknown>();
  for (const node of Object.values(g.nodes))
    if (isGraphInput(node)) inputValue.set(node.id, literalOf(node, "value"));
  if (inputValue.size === 0) return g;
  const nodes: OpGraph["nodes"] = {};
  for (const [id, node] of Object.entries(g.nodes)) {
    let inputs = node.inputs;
    for (const [port, v] of Object.entries(node.inputs)) {
      if (!isWire(v) || !inputValue.has(v.wire.node) || v.wire.port !== "value") continue;
      if (inputs === node.inputs) inputs = { ...node.inputs };
      inputs[port] = inputValue.get(v.wire.node);
    }
    nodes[id] = inputs === node.inputs ? node : { ...node, inputs };
  }
  // A projection also reads the fields inputs drive, not only the ports their wires reach.
  for (const source of Object.values(nodes))
    for (const d of drivesOf(source)) {
      const target = nodes[d.target];
      if (!target) continue;
      const head = d.field.split(".")[0]!;
      const held = target.inputs[head];
      const literal = isWire(held) ? held.value : held;
      const driven = withField({ [head]: literal }, d.field, inputValue.get(source.id))[head];
      nodes[d.target] = { ...target, inputs: { ...target.inputs, [head]: driven } };
    }
  return { ...g, nodes };
}

/**
 * The graph with each named input's value replaced — what evaluating a graph "with these inputs" means.
 * Unknown names are ignored; `undefined` values leave the default. Returns the same graph when nothing
 * changes, so an evaluation without inputs pays nothing.
 */
export function withInputValues(graph: OpGraph, values: Record<string, unknown> | undefined): OpGraph {
  if (!values) return graph;
  let out = graph;
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || !isGraphInput(graph.nodes[name])) continue;
    out = setGraphInputValue(out, name, value);
  }
  return out;
}

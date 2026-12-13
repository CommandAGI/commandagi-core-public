// The OP REGISTRY — how a domain gives MEANING to node types, mirroring the dynamics solver registry
// (`packages/domain/sim-core/solver.ts`: register a factory under a `kind`, look it up uniformly). Draw registers its
// raster/vector ops, Video its clip/effect/transition ops, Music its instrument/effect/mixer ops — each
// in ITS OWN registry so the vocabularies never collide (a Draw "blur" and a Video "blur" are distinct
// types in distinct registries). The substrate (evaluate/mutate/serialize) is registry-driven and never
// hard-codes a node type.

import type { GraphNode, Port } from "./types.js";
import { graphInputDef } from "./inputs.js";
import { graphCodeDef } from "./code.js";
import type { InputSpec } from "./input-spec.js";
import type { VariadicPortSet } from "./variadic.js";

/** Initial literals: optional and absent settings stay absent; mutable spec defaults belong to each node. */
export function defaultInputsOf(def?: { inputSpec?: InputSpec; defaultInputs?: () => Record<string, unknown> }): Record<string, unknown> {
  if (!def?.inputSpec) return def?.defaultInputs?.() ?? {};
  return structuredClone(Object.fromEntries(
    Object.entries(def.inputSpec)
      .filter(([, input]) => !input.optional && !input.absent)
      .map(([key, input]) => [key, input.default]),
  ));
}

/**
 * The definition of ONE node type. `TCtx` is the domain's evaluation context (a raster backend, a frame
 * compositor, an audio sample-rate + buffer pool) — passed straight through to `evaluate`, so the pure
 * substrate never knows what it is.
 */
export interface OpDef<TCtx = unknown> {
  /** The node `type` this defines (matches {@link GraphNode.type}). Unique within a registry. */
  type: string;
  /** Optional grouping for palettes/menus ("source", "filter", "composite", "instrument", …). */
  category?: string;
  /**
   * The DATA ports a wire is expected on, in display order. A node's settings (declared in {@link inputSpec})
   * are ports too — any of them can take a wire — but these are the ones an editor draws a socket for
   * first and the ones an op reads an upstream value from.
   */
  inputs: Port[];
  /**
   * VARIABLE LISTS OF PORTS — channels (`./variadic.ts`). Each set expands, per node, into `<set>.1 …
   * <set>.N` ports, one wire each; the node's channels are its ports, so the editor's "+ Channel" and
   * "×" change the node itself. This is the only way a node takes many upstreams on one input.
   */
  variadic?: VariadicPortSet[];
  /** Output ports, in display order. An output port id is what a {@link import("./types.js").PortBinding} names. */
  outputs: Port[];
  /**
   * THE TYPED DECLARATION OF THIS OP'S LITERAL-HOLDING INPUTS — the ports that hold a literal by default (a
   * distance, a colour, a mode). They live in the node's one `inputs` map beside the data ports and can be
   * wired like them.
   *
   * An {@link InputSpec} says the type, the default, the bounds, the permitted values and the physical
   * dimension of every such input, once. That is what makes a typed authoring SDK possible at all (there
   * is otherwise nothing to derive a signature from), and it is read by the node editor's widgets, by
   * input validation, and by generated documentation — five consumers, one declaration.
   *
   * Present ⇒ `defaultInputs` and `inputOptions` are redundant for this op and are not also set;
   * `defaultsOf(spec)` produces the former and `spec[key].options` the latter.
   */
  inputSpec?: InputSpec;
  /** Fresh literal inputs for a new node of this type, for an op with no {@link inputSpec}. */
  defaultInputs?: () => Record<string, unknown>;
  /**
   * ENUMERATED literal inputs, keyed by input name, for an op with no {@link inputSpec}. A node editor
   * infers a widget from an input's VALUE — a string becomes a free-text field — which is wrong whenever
   * the input is one of a fixed set: a resolution level, a solver family, an output role. Declaring the
   * options here turns that field into a dropdown, and is the only place that knows the set, so the widget
   * can never drift from what `evaluate` accepts.
   */
  inputOptions?: Record<string, { value: string; label: string }[]>;
  /**
   * Evaluate the node: given every port RESOLVED (`inputs`: a wired port's upstream output, otherwise its
   * literal; an empty port is `undefined`), produce the values leaving each OUTPUT port. Settings are read
   * from `inputs` too, never from the node, so a wired setting takes effect. Channels are read in order
   * with `orderedValues` / `channelValues`. The return is keyed by OUTPUT port id. Pure with respect to
   * the graph — side effects, if any, go through `ctx`.
   */
  evaluate(
    node: GraphNode,
    inputs: Record<string, unknown>,
    ctx: TCtx,
  ): Record<string, unknown>;
  /**
   * THIS OP'S OWN IDENTITY FOR ITS OUTPUTS — the escape hatch from structural hashing.
   *
   * `evaluateGraph` memoizes by CONTENT (`./hash.ts`): a node's downstream cone keys on the identity of
   * what the node produced, so an edit whose output is unchanged stops the invalidation cascade. The
   * generic hasher walks the value, and honestly REFUSES anything it cannot see into — a live engine
   * handle, a class instance, a value behind a closure. Such a node still evaluates correctly but is
   * unshared: it re-runs whenever anything upstream is touched.
   *
   * Declare this when the op owns a value the generic hasher cannot or should not walk:
   *
   *   • a mesh/texture/buffer that already carries a digest or a revision counter — return it, and skip
   *     hashing megabytes on every rebuild;
   *   • an opaque handle whose identity the domain tracks itself;
   *   • a value where the generic byte SAMPLING trade (see `hashBytes`) is not acceptable.
   *
   * Return a string that is stable and distinct for distinct values — it is namespaced before use, so it
   * only has to be unique within this op. Return `null` to state POSITIVELY that these outputs have no
   * content identity (skipping the generic attempt entirely); return `undefined` to defer to the generic
   * hasher.
   *
   * The contract is the one that makes caching safe: equal returns MUST mean equal outputs. A hash that
   * ignores a field which downstream ops read serves stale results, and a stale mesh reads as a
   * modelling bug rather than a cache bug.
   */
  hashOutputs?(
    outputs: Record<string, unknown>,
    node: GraphNode,
  ): string | null | undefined;
  /**
   * A GENERATOR node — its output is produced by an async, side-effecting model call (a creative
   * generative model), which cannot run inside the pure sync `evaluate`. The editor renders a "Run"
   * button; running the node bakes the model output into the node's ports and the substrate's
   * dirty-tracking re-evaluates downstream. `evaluate` for such a node is a pure passthrough of the
   * baked output. See docs/agents/GENERATIVE_MODELS.md.
   */
  runnable?: boolean;
}

/** A per-domain registry of {@link OpDef}s. Create one per domain (Draw / Video / Music / …). */
export interface OpRegistry<TCtx = unknown> {
  /** Register (or replace — last wins, like the solver registry) an op definition. */
  register(def: OpDef<TCtx>): void;
  /** The definition for a node type, or undefined if unregistered. */
  get(type: string): OpDef<TCtx> | undefined;
  /** Every registered definition (for palettes / introspection). */
  list(): OpDef<TCtx>[];
  /** The distinct `category` values present (undefined categories are omitted), in first-seen order. */
  categories(): string[];
}

/** Build an op registry for a domain. It starts with the built-in graph `input` op (`./inputs.ts`) and the
 *  built-in `code` op (`./code.ts`), so every domain can take graph inputs and code-declared parts. */
export function createOpRegistry<TCtx = unknown>(): OpRegistry<TCtx> {
  const defs = new Map<string, OpDef<TCtx>>([
    [graphInputDef.type, graphInputDef as OpDef<TCtx>],
    [graphCodeDef.type, graphCodeDef as OpDef<TCtx>],
  ]);
  return {
    register(def) {
      defs.set(def.type, def);
    },
    get(type) {
      return defs.get(type);
    },
    list() {
      return [...defs.values()];
    },
    categories() {
      const seen: string[] = [];
      for (const def of defs.values()) {
        if (def.category && !seen.includes(def.category)) seen.push(def.category);
      }
      return seen;
    },
  };
}

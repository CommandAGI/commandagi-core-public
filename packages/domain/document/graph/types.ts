// The UNIVERSAL OP-GRAPH — the domain-agnostic node-graph model every structured editor is built on.
//
// This is the ESSENCE abstracted out of 3D's feature graph (`packages/domain/3d-core/{types,document}.ts`)
// and its dynamics op graph (`packages/domain/3d-core/dynamics-graph.ts`). Draw, Paint, Video, Music,
// Decks, EDA and the stage (dynamics) graph are all structured around THIS core. It is pure — no DOM, no
// kernel, no solver runtime, no dependency on any domain.
//
// ── The model, in one breath ──────────────────────────────────────────────────────────────────────
//   • A NODE carries ONE map, `inputs`: port id → what that port holds. A port holds either a LITERAL
//     value (an extrude distance, a brush radius, a clip's in/out) or ONE WIRE ({@link Wire}) to an
//     upstream node's OUTPUT port. Any setting can be driven by a wire; a port with a wire ignores its
//     literal. There is no second settings map and no fan-in: a port has at most one wire.
//   • An EDGE is not a separate object: it is the wire the consuming port holds. Serialization is just
//     the node map — dump `nodes` to JSON and you have the whole graph.
//   • Many upstreams into one node is a VARIABLE LIST OF PORTS (`./variadic.ts`): channels `layers.1 …
//     layers.N`, each one port with one wire. The op's definition declares the set and its type.
//   • A graph's own INPUTS are nodes of the built-in `input` op (`./inputs.ts`); a graph with inputs used
//     inside another graph is a node whose ports are those inputs (`./instance.ts`).
//   • A domain does NOT subclass the node. It defines node TYPES via the registry (`registry.ts`).
//   • Evaluation (`evaluate.ts`) topologically orders the nodes, resolves every port (a wire to its
//     upstream output, otherwise its literal), runs the op's `evaluate`, and memoizes by content.
//
// The invariant every domain honors: THE GRAPH IS THE SOURCE OF TRUTH; the domain UI (a canvas, a
// timeline, a piano-roll, a mixer) is a PROJECTION of it. See graph/GRAPH.md.

/**
 * The type of value that flows along an edge. An OPEN string tag so each domain extends the vocabulary
 * without touching this file — Draw uses `"raster2d"` / `"vector2d"`, Video `"frames"`, Music
 * `"audio"` / `"midi"`, and any domain can use the built-in scalars `"number"` / `"any"`. Compatibility
 * is the domain's business; the substrate treats it as an opaque label.
 *
 * Two of the named tags are about TIME:
 *   • `"media"` — a FINISHED WORK this document quotes: a file, its intrinsic duration, its dimensions.
 *   • `"clip"` — that work PLACED: a source plus an in/out and a start, i.e. a thing that knows WHEN it
 *     is. Clips on a track's channels combine by their own start times, whichever channel each is on.
 */
export type PortType =
  | "raster2d"
  | "vector2d"
  | "frames"
  | "media"
  | "clip"
  | "audio"
  | "midi"
  | "number"
  | "any"
  | (string & {});

/** A named, typed port on a node — one slot a wire can plug into (input) or out of (output). */
export interface Port {
  /** Port id, unique within the node's input (or output) set — the key in `GraphNode.inputs`. */
  id: string;
  /** Human label for the port (UI). */
  name: string;
  /** The value tag carried through this port. */
  type: PortType;
}

/** The upstream end of a WIRE: a node id and one of that node's OUTPUT port ids. */
export interface PortBinding {
  /** The upstream node id whose output this port pulls from. */
  node: string;
  /** The upstream node's OUTPUT port id (by {@link Port.id}). */
  port: string;
}

/**
 * A port that holds a WIRE. `value` is the port's literal, kept while it is wired and ignored by
 * evaluation, so unwiring a setting gives back the value that was there before.
 *
 * Tagged (`{ wire: … }`) rather than a bare `{ node, port }` because a literal may itself be an object.
 * An object whose `wire` key holds `{ node, port }` strings is, by definition, a wire.
 */
export interface Wire {
  wire: PortBinding;
  value?: unknown;
}

/**
 * A node's one port map: port id → a literal value, or a {@link Wire}. `null` is an empty port (a
 * materialized channel with nothing on it). An absent key is a port left at the op's default.
 */
export type NodeInputs = Record<string, unknown>;

/**
 * A node = one operation, with ONE port map.
 * `disabled` mutes a node without deleting it (mirrors 3D's `suppressed` / dynamics' `enabled`);
 * `error` is populated by evaluation when the node fails; `meta` holds non-semantic data (canvas
 * `x`/`y` layout, collapse state, notes) that must round-trip but never affects the result.
 */
export interface GraphNode {
  id: string;
  /** The op TYPE — the key into the domain's {@link import("./registry.js").OpRegistry}. */
  type: string;
  /** Optional human label (falls back to the op def's type / category in UI). */
  label?: string;
  /** Port id → literal or {@link Wire}. Settings and data inputs alike. */
  inputs: NodeInputs;
  /** Mute this node (kept in the graph, skipped by evaluation) — 3D `suppressed` / dynamics `enabled`. */
  disabled?: boolean;
  /** Populated by {@link import("./evaluate.js").evaluateGraph} when this node throws / fails. */
  error?: string;
  /** Non-semantic, round-tripped data (canvas layout `x`/`y`, UI collapse, annotations). */
  meta?: Record<string, unknown>;
}

/**
 * A whole op graph: an id, the node map (the single source of truth), an optional list of terminal
 * `outputs` (the node ids whose results the editor renders), and free-form document `meta`. The graph's
 * own inputs are its `input` nodes (`./inputs.ts`). Serialization is just this object.
 */
export interface OpGraph {
  id: string;
  /** All nodes by id. The wiring lives in each node's `inputs`, so this map is the entire graph. */
  nodes: Record<string, GraphNode>;
  /** Terminal node ids the editor presents (the "render these" set); order is significant. */
  outputs?: string[];
  /** Document-level, non-semantic metadata (name, domain tag, view state). */
  meta?: Record<string, unknown>;
}

// ── Reading a port ────────────────────────────────────────────────────────────────────────────────

function isBinding(v: unknown): v is PortBinding {
  return (
    !!v &&
    typeof v === "object" &&
    typeof (v as PortBinding).node === "string" &&
    typeof (v as PortBinding).port === "string"
  );
}

/** Whether a port value is a {@link Wire}. */
export function isWire(value: unknown): value is Wire {
  return (
    !!value && typeof value === "object" && !Array.isArray(value) && isBinding((value as Wire).wire)
  );
}

/** A wire to `node`'s output `port`, optionally keeping the port's literal beside it. */
export function wire(node: string, port: string, value?: unknown): Wire {
  return value === undefined ? { wire: { node, port } } : { wire: { node, port }, value };
}

/** The wire on a node's port, or `null`. */
export function wireOf(node: GraphNode | undefined, port: string): PortBinding | null {
  const v = node?.inputs[port];
  return isWire(v) ? v.wire : null;
}

/** The literal a port holds — the kept literal when it is wired; `undefined` when absent. */
export function literalOf(node: GraphNode | undefined, port: string): unknown {
  const v = node?.inputs[port];
  return isWire(v) ? v.value : v;
}

/**
 * Every port's LITERAL, keyed by port id — what a settings panel reads. A wired port contributes the
 * literal it keeps (if any); empty (`null`) ports are left out.
 */
export function literals(node: GraphNode | undefined): Record<string, any> {
  const out: Record<string, unknown> = {};
  if (!node) return out;
  for (const [k, v] of Object.entries(node.inputs)) {
    if (isWire(v)) {
      if (v.value !== undefined) out[k] = v.value;
    } else if (v !== null && v !== undefined) out[k] = v;
  }
  // A nested port (`spec.transpose`) is a field of its base object to every reader, not a key of its own.
  if (Object.keys(out).some(isNestedPort)) return applyNestedPorts(out);
  return out;
}

/** Every wire on a node, in port order. */
export function wiresOf(node: GraphNode | undefined): { port: string; wire: PortBinding }[] {
  const out: { port: string; wire: PortBinding }[] = [];
  if (!node) return out;
  for (const [port, v] of Object.entries(node.inputs)) if (isWire(v)) out.push({ port, wire: v.wire });
  return out;
}

// ── Nested ports (a field inside an object-valued port) ──────────────────────────────────────────
//
// An object-valued port (`spec`, `settings`, a document slot's fields) has fields, and a field is a
// port too: `spec.transpose` holds a literal or one wire like any other. So a value inside an object
// can be driven by a wire — the alternative was that every field of an object was a literal forever,
// because a wire takes a whole port.
//
// The dotted key is a port id in the one map. Evaluation and `literals()` apply it into its base
// object AFTER the base's own value, so a nested port wins over the field already in the object.

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * A port id that names a field inside an object-valued port.
 *
 * A trailing positive integer is a VARIADIC CHANNEL (`layers.2`, `./variadic.ts`), not a field — the
 * two spellings share the dot, and the channel is the one already in every stored graph. So a field
 * inside an array is not expressible as a port id; a field of an object is (`spec.transpose`,
 * `env.attack`).
 */
export function isNestedPort(port: string): boolean {
  const cut = port.lastIndexOf(".");
  return cut > 0 && cut < port.length - 1 && !/^[1-9][0-9]*$/.test(port.slice(cut + 1));
}

/** Refuse a port path whose segments could reach an object's prototype. */
export function assertPortPath(port: string): void {
  for (const segment of port.split(".")) {
    if (FORBIDDEN_SEGMENTS.has(segment)) {
      throw new Error(`the port "${port}" names "${segment}", which cannot be a field of a value`);
    }
  }
}

/** Set `value` at a dotted path on `target`, cloning the objects/arrays along the path. */
export function setPortPath(target: Record<string, unknown>, port: string, value: unknown): void {
  const path = port.split(".");
  assertPortPath(port);
  let cur: Record<string, unknown> | unknown[] = target;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    const prev: unknown = (cur as Record<string, unknown>)[key];
    const nextKey = path[i + 1]!;
    const next: Record<string, unknown> | unknown[] = Array.isArray(prev)
      ? [...prev]
      : prev && typeof prev === "object"
        ? { ...(prev as Record<string, unknown>) }
        : /^\d+$/.test(nextKey)
          ? []
          : {};
    (cur as Record<string, unknown>)[key] = next;
    cur = next;
  }
  (cur as Record<string, unknown>)[path[path.length - 1]!] = value;
}

/**
 * Apply every nested port of a port map into its base value. Plain ports pass through as they are;
 * a nested port whose value is `undefined` is skipped (a wire that produced nothing leaves the field).
 */
export function applyNestedPorts(ports: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const nested: [string, unknown][] = [];
  for (const [port, value] of Object.entries(ports)) {
    if (isNestedPort(port)) {
      if (value !== undefined) nested.push([port, value]);
    } else out[port] = value;
  }
  for (const [port, value] of nested) setPortPath(out, port, value);
  return out;
}

/** The distinct upstream node ids a node's wires reference. */
export function upstreamIds(node: GraphNode | undefined): string[] {
  const out: string[] = [];
  for (const { wire: w } of wiresOf(node)) if (!out.includes(w.node)) out.push(w.node);
  return out;
}

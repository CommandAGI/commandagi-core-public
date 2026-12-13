// ─────────────────────────────────────────────────────────────────────────────
// The node-graph editor CONTRACT — the one shared surface every piece builds on.
//
// A Blender-style dataflow node editor that is a SECOND PROJECTION of a domain graph.
// The renderer (`./editor/*`) knows nothing about `OpGraph` or agent plumbing — it speaks
// only the view model + `NodeGraphBinding` below. Per-domain ADAPTERS (`./adapters/*`) map
// their substrate into this shape:
//
//   • editor op-graph  (`@commandagi/document/graph`)  → Draw / Music / Video / 3D
//   • agent Model Fabric plumbing (declarative desired-state) → the mind + transducer graph
//
// Two laws hold for both kinds: the graph is the source of truth, and a solver runs over it
// (editors → `evaluateGraph`; agent → the reconcile controller). The editor never stores
// authoritative state; every gesture is a pure mutation the adapter applies to its own store.
//
// MONOCHROME DISCIPLINE (docs/product/DESIGN.md): socket *type* is encoded by SHAPE + a neutral
// gray ramp, NEVER by hue. Only `good|warn|bad` badges carry color. See `SOCKET_SHAPE` below —
// the renderer owns the visual; adapters only supply the `type` string.
// ─────────────────────────────────────────────────────────────────────────────

import type { GraphProjection } from "./graphEditability";

export type { GraphProjection };

export type SocketDirection = "in" | "out";

/** A port as the editor sees it. `type` is a semantic string mapped to a shape + gray shade. */
export interface NGSocket {
  id: string;
  name: string;
  type: string; // raster2d | vector2d | frames | audio | midi | number | visual | auditory | linguistic | spatial | any | …
  direction: SocketDirection;
  /** a SETTING port: it holds a literal (edited in the row's widget) unless a wire drives it. */
  setting?: boolean;
  /**
   * THIS PORT'S NUMBER — its 1-based position in the ORDERED input set named by {@link set}.
   *
   * Present ⇒ the port belongs to a numbered set and its number IS its meaning: port 1 composites over
   * port 2, stage 1 runs before stage 2. The renderer draws it, because an order that is only implied by
   * where a row happens to sit is the hidden information the numbered-port model exists to abolish
   * (`@commandagi/document/graph/variadic.ts`). Absent ⇒ an ordinary port, rendered exactly as before.
   */
  ordinal?: number;
  /** The ordered set this port belongs to (see {@link NGVariadicSet.id}). Present iff {@link ordinal} is. */
  set?: string;
}

/**
 * An ORDERED, RESIZABLE input set on a node — what the count picker on the node box resizes.
 *
 * The domain declares the set (name, bounds); the NODE carries the count; the dock renders a control for
 * it. Everything here is derived by the adapter from the domain's own declaration, so the editor knows
 * no node type and no port name — a node whose def declares no set has no `variadic` and draws exactly as
 * it always did.
 */
export interface NGVariadicSet {
  /** Set id — the stem of every port id in it (`"tracks"` → `"tracks.1"`, `"tracks.2"`, …). */
  id: string;
  /** The domain's human name for ONE member ("Track"), which is also what the count control is labelled by. */
  name: string;
  /** The value tag every channel of the set carries (the declaration's `type`); a dropped wire must fit it. */
  type: string;
  /** How many ports this node currently has in the set. */
  count: number;
  /** The bounds the set declares. The control never offers a count outside them. */
  min: number;
  max: number;
  /** The concrete port ids, in order: index `i` is port `i + 1`. */
  ports: string[];
}

/**
 * One row of a CASE TABLE — a categorical alternative: a name, and the upstream node that supplies it.
 *
 * Deliberately in the domain-neutral vocabulary. A "case" here is nothing more than *a name for one of
 * the things wired into a port*; a domain that reads the name off a signal, one that reads it off a
 * clock, and one that reads it off a menu are all the same table to this editor.
 */
export interface NGCaseRow {
  /** The name the selecting value must produce to take this branch. The one field a person edits. */
  name: string;
  /** The upstream node id this case forwards. DERIVED FROM THE WIRE — never typed by hand. */
  node: string;
  /** Optional human label; falls back to `name`. */
  label?: string;
}

/** An inline widget shown on an UNCONNECTED input socket (or in the node body). Renders `node.params`. */
export type NGWidget =
  | {
      kind: "number";
      key: string;
      value: number;
      min?: number;
      max?: number;
      step?: number;
      label?: string;
    }
  | { kind: "text"; key: string; value: string; label?: string }
  | { kind: "toggle"; key: string; value: boolean; label?: string }
  | {
      kind: "select";
      key: string;
      value: string;
      options: { value: string; label: string }[];
      label?: string;
    }
  | { kind: "color"; key: string; value: string; label?: string }
  // An inline media upload (a GenNode's unconnected image/mesh/video/audio input) — the picked file is
  // read to a data URI and stored in the node param, so a generator node is self-contained (no upstream
  // source needed). `value` truthy ⇒ a file is set. `accept` narrows the file picker.
  | { kind: "file"; key: string; value?: string; accept?: string; label?: string }
  /**
   * A CASE TABLE — rows of `{ name, node }` naming the alternatives wired into one input port.
   *
   * The rows are NOT free-form: one row exists per node wired into `sourcePort`, so the table and the
   * wires can never disagree (a domain that checks them against each other — and the stage domain
   * refuses in BOTH directions — would otherwise error the moment a wire is dragged). Dragging a wire
   * adds or removes a row; the person edits the NAME, which is the only part a wire cannot supply.
   * `sourcePort` is carried so the widget can say where a row came from and stay empty-but-explained
   * when nothing is wired yet.
   */
  | {
      kind: "cases";
      key: string;
      rows: NGCaseRow[];
      /** the input port id whose wired upstream nodes are these rows. */
      sourcePort: string;
      /** display name of that port, for the empty state. */
      sourceName?: string;
      /** upstream node titles, so a row can name its branch in the reader's words. */
      titles?: Record<string, string>;
      label?: string;
    };

/**
 * WHAT A NODE'S OUTPUT CARRIES — the domain's own description of the thing on the wire, for domains
 * that can COUNT it but cannot RENDER it.
 *
 * Previewing is a hover on a connection (see `./wirePreview.ts`), and a hovered wire must never
 * degrade to a blank frame: a bundle of 117 structures and a bundle of none look identical as an
 * empty box, and the reader concludes "empty" when the truth is "not shown". The 3D/stage domain is
 * the motivating case — every one of its wires carries a BUNDLE and it ships no raster preview at
 * all. `packages/applets/3d-design/src/ui/model/stage-projection.ts` already writes `meta.members`,
 * `meta.representations` (a `level·kind` histogram) and `meta.governed` onto each stage node, which
 * is exactly this shape; `adapters/opgraph.ts` lifts them.
 */
export interface NGCarried {
  /** how many things leave this node (bundle members, list length, …). */
  count: number;
  /** singular noun for one of them; the renderer pluralizes. Defaults to "item". */
  unit?: string;
  /** what kind they are — a histogram, e.g. `{ "organ·mesh": 96, "cell·point-cloud": 21 }`. */
  breakdown?: Record<string, number>;
  /**
   * Further labelled facts, e.g. how many of them this node's solver governs.
   *
   * A `number` stays a number here on purpose: an adapter maps a DOCUMENT into the view model and has
   * no viewer to format for, so a count that arrived pre-stringified would carry whichever locale the
   * adapter happened to run in (.old/docs/product/I18N.md §4). `carriedFacts` in `./wirePreview.ts` is the
   * one place that turns it into text, and it holds the resolved `FormatContext`.
   */
  extra?: { label: string; value: string | number }[];
}

/** A node as the editor sees it. Positions come from `meta.x`/`meta.y` (or auto-layout when absent). */
export interface NGNode {
  id: string;
  /** registry type key — drives add-menu grouping + header label. */
  type: string;
  title: string;
  /** header grouping (→ neutral header shade + add-menu section). */
  category?: string;
  x: number;
  y: number;
  /** Every input port the node HAS: the def's fixed ports, then each ordered set expanded + numbered. */
  inputs: NGSocket[];
  outputs: NGSocket[];
  /** The ordered input sets this node's type declares, with this node's counts. Drives the port picker. */
  variadic?: NGVariadicSet[];
  /** body widgets not tied to a socket (rendered in node body, in order). */
  widgets?: NGWidget[];
  /** widget shown ON an input socket row when that socket is unconnected (socketId → widget). */
  socketWidgets?: Record<string, NGWidget>;
  /** disabled/suppressed — muted without deleting. */
  muted?: boolean;
  /** a terminal `outputs` node — what the presentation-above renders. */
  isOutput?: boolean;
  /** a Viewer node: shows the value of whatever feeds it (see `NGPreview`). An IN-GRAPH node the user
   *  places deliberately — unrelated to the deleted bottom viewer strip, which watched the selection. */
  isViewer?: boolean;
  /** the domain's description of what leaves this node, for wire previews it cannot render. */
  carries?: NGCarried;
  /** a GENERATOR node (a creative model): shows a "Run" button that fires `NodeGraphBinding.runNode`.
   *  Model calls are async + side-effecting, so they live OUTSIDE the pure sync `evaluate` — Run bakes
   *  the model's output into the node, and dirty-tracking re-evaluates downstream. See GENERATIVE_MODELS.md. */
  runnable?: boolean;
  /** a runnable node whose async Run is currently in flight (renders a spinner, disables Run). */
  running?: boolean;
  /** the primary/required node (e.g. the agent mind) — cannot be removed. */
  pinned?: boolean;
  collapsed?: boolean;
  error?: string;
  /** coverage/validation flag (e.g. "mind can't consume visual"); the one place color is allowed. */
  badge?: { level: "good" | "warn" | "bad"; text: string };
  /**
   * THIS NODE HOLDS A GRAPH. Not "this node is a container" — the editor has no such concept and does
   * not want one. It is the strictly weaker, strictly structural fact that one of the node's params IS
   * a graph of the same kind as the one being drawn, which is the only thing descent needs to know.
   *
   * Present ⇒ the node offers an ENTER affordance and can be descended into (`NodeGraphBinding.enter`).
   * `nodes` is how many nodes are in there, so a folded subsystem still says how big it is instead of
   * reading as an empty box.
   */
  inner?: { nodes: number };
}

/** A wire (input binding) as the editor sees it. */
export interface NGEdge {
  id: string;
  from: { node: string; socket: string };
  to: { node: string; socket: string };
}

export interface NGGraph {
  nodes: NGNode[];
  edges: NGEdge[];
  /** terminal node ids the presentation renders (mirrors OpGraph.outputs). */
  outputs?: string[];
}

/** The value on a socket — for wire/port hover previews, pinned popovers, and Viewer nodes.
 *  Rendered per port type; adapters fill exactly one payload field (or `loading`).
 *  An adapter that has NO value to give must return an EMPTY payload, never `loading: true` — a
 *  `loading` that can never resolve is a spinner that lies. `./wirePreview.ts` turns an empty payload
 *  into an honest sentence (or the node's `carries` facts). */
export interface NGPreview {
  type: string;
  loading?: boolean;
  /** the wire genuinely holds nothing right now (not "we can't draw it") — the two read very
   *  differently to a person, so they are two different sentences on the preview card. */
  absent?: boolean;
  error?: string;
  raster?: string; // image data/blob URL
  waveform?: number[]; // audio samples (downsampled)
  frames?: string[]; // filmstrip thumbnails
  midi?: { notes: { pitch: number; start: number; dur: number }[]; length?: number };
  number?: number;
  text?: string;
  json?: unknown;
  /**
   * A ROUTING DECISION in transit — which downstream nodes this value switched on and off, and, when
   * the decider picked ONE named alternative rather than unioning several, which one it picked.
   *
   * This is a dataflow fact, not a domain one: any graph where a node decides what runs has it. It
   * gets its own payload because the alternative is a wire whose value renders as `fields 4 · keys
   * node, on, off, cases` — technically true and useless, when the actual question a reader has in
   * front of this wire is *why is that stage not running*. `picked` is the answer, so it leads.
   */
  decision?: {
    /** the case name the decider took. Absent when several cases can match at once and their sets union. */
    picked?: string;
    /** node ids switched ON. */
    on: string[];
    /** node ids switched OFF — the reason anything downstream of them is absent. */
    off: string[];
    /** every case that was considered, in declaration order. */
    cases?: { label: string; when: string; matched: boolean }[];
  };
}

/** A catalog entry for the add-node search menu (Shift+A / Tab). */
export interface NGNodeTypeDef {
  type: string;
  title: string;
  /**
   * The domain's own grouping, read by `./addMenuTree.ts` as a "/"-separated PATH — so a domain gets a
   * second declared level for free by writing `"Solid/Boolean"`, with no schema change anywhere.
   *
   * ABSENT IS A REAL ANSWER, not a gap to fill in: a type that declares no category has an empty menu
   * path, and the empty path is the ROOT, so it renders as a top-level row. Do NOT substitute a
   * placeholder here — an invented "Other" bucket buries the one type nobody classified one level
   * deeper than everything that was.
   */
  category?: string;
  description?: string;
  /**
   * WHERE this type may be placed. `"any"` (the default) is offerable anywhere; `"inner"` means the
   * type only means something INSIDE a node that holds a graph — a boundary node, whose whole job is
   * to republish what arrived at the enclosing node's ports.
   *
   * Advisory, and deliberately so: the domain is what refuses an illegally-placed node, loudly, at
   * evaluation. This only keeps the add menu from offering a person a node that cannot work where
   * they are standing.
   */
  scope?: "any" | "inner";
}

export interface NGSocketRef {
  node: string;
  socket: string;
}

/**
 * THE BINDING. An adapter implements this to expose a domain graph to the editor. Every mutation
 * returns void — the adapter applies it to its OWN store (which owns undo/redo), then notifies via
 * the subscription so the editor re-reads `getGraph()`.
 */
export interface NodeGraphBinding {
  /** stable id (for React keys / preview cache scoping). */
  id: string;
  title?: string;
  /**
   * PERMISSION, and only permission — a document this viewer may not write. It is deliberately NOT how
   * a derived graph is expressed: see `projection` below and `./graphEditability.ts` for why the two
   * were separated (they were briefly one flag, and it locked a document its owner had every right to
   * edit).
   */
  readOnly?: boolean;
  /** Why, in the editor's own words — see {@link EditGateInput.readOnlyReason}. */
  readOnlyReason?: string;
  /**
   * THIS GRAPH IS A PROJECTION of something else, and here is what editing it costs.
   *
   * Present ⇒ the editor asks once, before the first edit of the session, showing the declared
   * consequences — and then edits proceed normally. Absent ⇒ the graph IS the document (Draw / Video /
   * Music / 3D) and there is nothing to say.
   */
  projection?: GraphProjection | null;

  /** current view model. */
  getGraph(): NGGraph;
  /** subscribe to store changes; returns an unsubscribe. */
  subscribe(cb: () => void): () => void;

  // ── mutations ──────────────────────────────────────────────────────────────
  /**
   * Move nodes, all in one mutation. A tidy or an auto-layout moves every node: one mutation each made the host
   * check its whole document once per node (a laid-out board's 800 conductors froze the page for 6 s).
   */
  moveNodes(moves: Iterable<readonly [id: string, at: { x: number; y: number }]>): void;
  connect(from: NGSocketRef, to: NGSocketRef): void;
  disconnect(edgeId: string): void;
  setParam(nodeId: string, key: string, value: unknown): void;
  addNode(type: string, x: number, y: number): void;
  removeNode(id: string): void;
  setMuted(id: string, muted: boolean): void;
  setOutput?(id: string, isOutput: boolean): void;
  /** Run a generator node (a `runnable` GenNode): call its model async, bake the output into the node,
   *  and land it into the domain (e.g. a 3D splat/mesh feature). No-op for non-runnable nodes / when
   *  the domain provides no runner. */
  runNode?(id: string): void | Promise<void>;

  // ── ordered input sets (see NGVariadicSet) ────────────────────────────────
  //
  // THREE VERBS, NOT ONE, because they are three different acts and the substrate refuses to let a UI
  // blur them (`@commandagi/document/graph/variadic.ts`):
  //   · resizing removes the HIGHEST-numbered ports and renumbers NOTHING;
  //   · removing a port in the middle COMPACTS, which renumbers — a reordering the author must ask for;
  //   · moving a binding renumbers nothing and destroys nothing.
  // Each THROWS rather than doing something adjacent to what was asked; the editor catches and speaks it.

  /**
   * Set a set's port count. Shrinking over a port that carries a wire THROWS, naming the ports — pass
   * `detach` only once a person has been shown that list and said yes.
   */
  setPortCount?(nodeId: string, setId: string, count: number, opts?: { detach?: boolean }): void;
  /** Remove the port at `index` (1-based) and compact — the "delete this layer" gesture. Same wire rule. */
  removePort?(nodeId: string, setId: string, index: number, opts?: { detach?: boolean }): void;
  /** Move the binding at `from` to position `to`, sliding the ports between. No wire is destroyed. */
  movePortBinding?(nodeId: string, setId: string, from: number, to: number): void;
  /**
   * A wire dropped on "+ Channel": append channel `<set>.N+1` and wire `from` into it, as ONE edit (one
   * undo step). Growing past the set's maximum throws, like every verb here.
   */
  appendChannel?(from: NGSocketRef, nodeId: string, setId: string): void;

  // ── catalog + preview ────────────────────────────────────────────────────
  nodeTypes(): NGNodeTypeDef[];
  /** the value on a socket, for tooltip / popover / Viewer. May be async (live channel tap / eval). */
  preview(ref: NGSocketRef): NGPreview | Promise<NGPreview>;

  // ── descent: editing the graph a node holds ───────────────────────────────
  /**
   * A binding over the graph held inside `nodeId`, or `null` when that node holds none.
   *
   * The returned binding is an ORDINARY binding — same methods, same renderer — so an inner graph is
   * drawn by the same canvas as the outer one and nothing about the editor is duplicated for depth.
   * The contract that makes descent safe is that its mutations route through the SAME store as this
   * one's: an edit inside is an edit of the containing node's params, so the host's undo history sees
   * one stack, not two, and there is no second source of truth to reconcile.
   *
   * Absent ⇒ the domain has no nesting and the editor never offers to descend.
   */
  enter?(nodeId: string): NodeGraphBinding | null;

  /**
   * WRAP the given nodes into a single node that holds them — the authoring gesture that produces a
   * nested graph in the first place (without it, nesting can only be produced by code).
   *
   * The adapter moves the nodes into the new node's own graph, inserts the boundary nodes, and rewires
   * every wire that crossed the selection to that boundary, in ONE `mutate` (so it is one undo step).
   * It must be SEMANTICS-PRESERVING: the document evaluates afterwards to exactly what it did before.
   * When a selection cannot be wrapped without changing the meaning, this THROWS with a sentence
   * naming the obstacle — the editor toasts it. It never wraps "as best it can".
   *
   * Absent ⇒ the domain has no nesting and the editor never offers to wrap.
   */
  wrapNodes?(ids: string[]): void;

  // ── optional external selection sync (editor ↔ presentation-above) ─────────
  onSelect?(id: string | null): void;
  selectedNodeId?: string | null;
}

export interface NodeGraphEditorProps {
  binding: NodeGraphBinding;
  className?: string;
  /** Draw the tool icons floating over the canvas's top-right corner, with no header row (the bottom pane's graph tab). */
  floatTools?: boolean;
  /** fired when the selected node changes (drives bidi highlight in the presentation above). */
  onSelectNode?: (id: string | null) => void;
}

// ─── Monochrome socket encoding (renderer default; shared so adapters/tests agree) ──────────────
// Type → glyph shape. Fill is a neutral gray ramp keyed off design tokens (renderer owns the ramp).
export type SocketGlyph = "circle" | "square" | "diamond" | "triangle" | "hex" | "pentagon" | "bar";

export const SOCKET_SHAPE: Record<string, SocketGlyph> = {
  // ── Ports whose reader is the COMPILER, not another node ──
  // A `gate` (which nodes run) and a `plan` (the compiled inner program) are not values another node
  // consumes — nothing downstream can be wired to them, and drawing them as one more data pin invites
  // exactly that. They share ONE glyph, a flat bar, so the two read as the same KIND of port: a tap the
  // machinery reads on its way past. Monochrome discipline intact — it is a shape, not a hue.
  gate: "bar",
  plan: "bar",
  // editor op-graph port types
  raster2d: "square",
  vector2d: "diamond",
  frames: "hex",
  audio: "triangle",
  midi: "pentagon",
  number: "circle",
  // agent Model Fabric modality types
  visual: "square",
  auditory: "triangle",
  linguistic: "circle",
  spatial: "diamond",
  proprioceptive: "hex",
  semantic: "pentagon",
  temporal: "hex",
  affective: "pentagon",
  abstract: "circle",
  any: "circle",
};

export function socketShape(type: string): SocketGlyph {
  return SOCKET_SHAPE[type] ?? "circle";
}

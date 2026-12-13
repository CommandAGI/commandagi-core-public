# The universal op-graph substrate

`@commandagi/document/graph` is the shared, domain-agnostic **node-graph core** that every
structured editor is built around. Draw (2D 3D), Video, and the new Music studio are all projections
of an op graph; 3D's feature graph and the dynamics solver graph are recognized **instances** of it.

It is the ESSENCE abstracted out of two proven per-domain graphs already in the tree:

- **3D's feature graph** — `packages/domain/3d-core/{types,document}.ts`: a `features` Record + an `order` timeline
  - a rebuild. ~~(We do **not** migrate 3D; we recognize it as an instance of this substrate.)~~
    **REVERSED 2026-09-02.** 3D was never meant to be a timeline. The timeline is the LEFT-HAND
    SURFACE PROJECTION of the graph — the Onshape-style feature list — and the `order` array is an
    implementation of that projection that got mistaken for the model. 3D migrates ONTO this
    substrate; `opgraph-projection.ts` inverts from "the graph is a lossy view of the timeline" to
    "the timeline is a faithful view of the graph". This historical integration context
    is not required to use the public graph substrate.
    **Wave K (2026-09-30): a 3D document is its graph** (the graph its `.3d.tsx` declares): one `OpGraph` — features, datum
    planes (`plane`), parameters (graph `input` nodes, their whole-port bindings wires) and the document's
    other fields (`3d.<field>` nodes) — and `ThreeDDocument` is the 3D editor's and kernel's projection of it
    (`packages/domain/3d-core/graph-body.ts`, `docs/formats.md` § the 3D document's body).
- **The dynamics op graph** — `packages/domain/3d-core/dynamics-graph.ts`: nodes with typed input/output
  channels, and the solver **registry** ergonomics of `packages/domain/sim-core/solver.ts`.

The module is **pure** — no DOM, no kernel, no solver runtime, no dependency on any domain.

---

## The model

Five ideas, and one file (`types.ts`) that names them:

1. **A node has ONE map of ports, `inputs`.** A port holds either a **literal** (an extrude distance, a brush
   radius, a clip's in/out) or **one wire** `{ wire: { node, port } }` to an upstream node's output port. Settings
   and data inputs are the same kind of port, so any setting can be driven by a wire; a port with a wire ignores its
   literal (the literal is kept beside the wire as `value`, so unwiring gives it back). `null` is an empty port.
2. **An edge is a wire held by the consuming port — not a separate object.** Serialization is just the node map.
3. **There is no fan-in.** A node that takes many inputs (a mixer, a composite, a layer stack, a boolean union, a
   group, a net's pins) declares a **channel set** (`OpDef.variadic`); its channels are the ports `<set>.1 …
   <set>.N`, one wire each, numbered in order and all written down (`./variadic.ts`). The editor shows them as a
   list with "+ Channel" at the bottom and "×" beside each channel.
4. **A field inside an object-valued port is a port too.** `spec.transpose`, `env.attack` hold a literal or one
   wire; evaluation and `literals()` apply it into its base object after the base's own value, so a wire drives one
   field of an object without replacing the rest. A trailing positive integer is a channel (`layers.2`), not a field
   (`./types.ts` `isNestedPort`, `setPortPath`).
5. **A graph's own inputs are nodes of the built-in `input` op** (`./inputs.ts`, registered in every registry): the
   node's id is the input's name, its `value` port the default, and what it drives is wired from its `value`
   output. A graph with inputs used in another graph is a node whose ports are those inputs (`./instance.ts`).
6. **A part of a graph can be a source file: a node of the built-in `code` op** (`./code.ts`, in every registry).
   Its `source` port names a `.ts`/`.tsx`/`.js`/`.jsx`/`.py` file beside the document, and its other ports are the
   file's inputs. The file declares a subgraph with the SDK's `commandagi/design` primitives. The host runs it in a
   sandbox (`../code`: a no-network worker, cached by content hash + inputs), and `evaluateGraph(…, { code })`
   evaluates the subgraph with the same registry, so the node outputs what the file defines. A run evaluation lacks
   is reported (`codeRequests`), never guessed. Structure-reading editors merge the subgraph in (`expandCode`) and
   never write it back (`collapseCode`); a graph editor shows the node as one block (`codeBlockView`).
   `docs/formats.md` § code nodes.

A domain defines node TYPES via its **registry** (`OpDef`: data ports `inputs`, channel sets `variadic`, the typed
declaration of its literal-holding inputs `inputSpec` (`input-spec.ts`), `outputs`, `evaluate`). The graph stays generic; the meaning lives in the registry.

```ts
interface PortBinding { node: string; port: string }
interface Wire { wire: PortBinding; value?: unknown }       // a port with a wire (value = its kept literal)
type NodeInputs = Record<string, unknown>;                   // port id → literal | Wire | null

interface GraphNode {
  id: string;
  type: string; // key into the domain registry
  label?: string;
  inputs: NodeInputs; // the one map: settings and data ports, literals and wires
  disabled?: boolean; // mute without deleting (3D `suppressed`)
  error?: string; // set by evaluate on failure
  meta?: Record<string, unknown>; // canvas x/y, UI state — round-trips, no effect
}

interface OpGraph {
  id: string;
  nodes: Record<string, GraphNode>; // the single source of truth
  outputs?: string[]; // terminal node ids the editor renders
  meta?: Record<string, unknown>;
}

// reading a port
isWire(v): v is Wire;  wire(node, port, value?): Wire;
wireOf(node, port): PortBinding | null;  literalOf(node, port);  literals(node);  wiresOf(node);  upstreamIds(node);
```

## The registry / evaluate / dirty-rebuild contract

**Registry** (`registry.ts`) — one per domain, so Draw ops and Music ops never collide:

```ts
interface OpDef<TCtx = unknown> {
  type: string;
  category?: string;
  inputs: Port[];
  variadic?: VariadicPortSet[];
  outputs: Port[];
  inputSpec?: InputSpec;                        // the typed literal inputs: type, default, bounds, options, dimension
  defaultInputs?: () => Record<string, unknown>; // fresh literal inputs, for an op with no inputSpec
  inputOptions?: Record<string, { value: string; label: string }[]>; // enum inputs, for an op with no inputSpec
  evaluate(
    node: GraphNode,
    resolvedInputs: Record<string, unknown>,
    ctx: TCtx,
  ): Record<string, unknown>;
}
interface OpRegistry<TCtx = unknown> {
  register(def: OpDef<TCtx>): void;
  get(type: string): OpDef<TCtx> | undefined;
  list(): OpDef<TCtx>[];
  categories(): string[];
}
function createOpRegistry<TCtx = unknown>(): OpRegistry<TCtx>;
```

`evaluate(node, inputs, ctx)` receives **every port resolved**: a wired port's upstream output (undefined when that
upstream produced nothing), otherwise its literal. Settings are read from `inputs`, never from the node, so a wired
setting takes effect. Channels are read with `orderedValues(node, set, inputs)` / `channelValues(...)`. The return is
keyed by **output port id**.

**Input specs** (`input-spec.ts`) — an `InputSpec` is `Record<string, InputDef>` (`type`, `default`, `min`/`max`/`step`,
`options`, `dimension`, `label`, `doc`, `optional`). `InputsOf<S>` is its value type, `AuthoredInputs<S>` what an
author may pass (every input optional), `defaultsOf(spec)` a fresh literal map, `validateInputs(spec, inputs)` every
`InputIssue` (`{ input, message }`, an unknown input included), and `resolveInputs(spec, inputs)` the defaults merged
under the authored inputs, throwing on any issue. The authoring SDK (`../authoring.ts` `defineOp`) is typed by it.

Node creation uses `defaultInputsOf(def)` (`registry.ts`): it copies the spec's required defaults, including nested
arrays and objects. Optional settings stay absent until authored; their spec default still supplies the editor's
widget. An unplaced image thus keeps its source dimensions, and text keeps automatic spacing. A definition without
a spec supplies its `defaultInputs` factory. Draw and the node editor use this same creation rule; Draw declares
each setting only in its spec.

**Evaluate** (`evaluate.ts`) — the op-graph rebuild every editor needs:

```ts
// Keyed by a node's content-addressed INPUT hash — NOT by node id.
type EvalCache = Map<string, CachedNode>;
interface CachedNode {
  hash: string; // what it was computed FROM
  outputs: Record<string, unknown>;
  contentHash?: string; // identity of what it PRODUCED; absent = unhashable
}
interface EvaluateResult {
  outputs: Record<string /*nodeId*/, Record<string /*port*/, unknown>>;
  errors: Record<string /*nodeId*/, string>; // "cycle" | unknown-type | thrown message
  order: string[]; // topological order actually used
  contentHashes: Record<string /*nodeId*/, string>; // absent where the value has no content identity
}
function evaluateGraph<TCtx>(
  graph: OpGraph,
  registry: OpRegistry<TCtx>,
  ctx: TCtx,
  opts?: { cache?: EvalCache; cacheLimit?: number; inputs?: Record<string, unknown>; targetNodeIds?: string[] },
): EvaluateResult;
```

- **Topological order** via Kahn's algorithm over the input-binding edges.
- **Cycle detection**: cyclic nodes are reported in `errors` (message `"cycle"`) and skipped —
  evaluation **never hangs**.
- **Graph inputs.** `opts.inputs` sets the graph's `input` nodes' values by name before evaluation (what
  evaluating a graph "with these inputs" means); the value flows into those nodes' hashes like any literal.
- **CONTENT-ADDRESSED memoization.** A node's key is `(type + canonical literals of its unwired ports + disabled +
  the CONTENT HASHES of the upstream OUTPUTS its wires read)` — a wired port's kept literal is not in it, and the cache is keyed by that hash rather than by
  the node id. Two consequences, both deliberate:
  - **The cascade stops where the DATA stops changing.** A node whose literal inputs moved but whose outputs
    did not produces the same content hash, so its descendants hit their memo. Previously each node
    chained its upstreams' *structural* hashes, so any edit invalidated the whole descendant cone —
    including edits whose output was identical.
  - **Identical work is shared** across nodes, across graphs and across documents. A copy-pasted
    subtree, and a script's hundredth generated variant, reuse the first result. Two identical nodes in
    one graph collapse to a single evaluation.
- **Unhashable values are refused, not guessed** (`hash.ts`). A node emitting a live handle or an
  opaque class instance gets no `contentHash`; it still evaluates correctly but falls back to
  structural identity, so it is unshared and re-runs whenever anything upstream moves. It can never
  serve a false hit — which is the invariant an in-place-mutated handle used to be able to break. A
  domain declares `OpDef.hashOutputs` to supply its own identity (a mesh digest, a revision counter)
  and get full content addressing back.
- **The cache bound is a POLICY, not a consequence.** It used to be implicitly bounded by the current
  graph's node set (anything absent was evicted); cross-graph reuse is exactly what that would throw
  away, so it is now LRU-bounded by `cacheLimit` (default `DEFAULT_CACHE_LIMIT`). Entries touched this
  pass are never evicted. An editor with heavy outputs should pass its own graph size; a script
  generating documents in bulk should pass something much larger, or `Infinity`.
- **Disabled** nodes are excluded from the order and from `outputs`; their downstream inputs resolve to
  `undefined`.
- **No I/O anywhere.** `evaluate.ts` imports only `types`, `registry`, `inputs` and `hash` — no fs,
  no fetch, no drive. A script may build, evaluate and compose graphs entirely in memory; a document
  never has to exist as a file to be evaluated.

**Mutate** (`mutate.ts`) — pure, immutable edits (every fn returns a NEW `OpGraph`, like 3D's document
helpers), so undo/redo + React state are trivial:

```ts
function newNodeId(type: string): string;
function createGraph(id?: string, meta?: Record<string, unknown>): OpGraph;
function addNode(graph, node): OpGraph;
function removeNode(graph, id): OpGraph; // cuts wires to it (each port falls back to its kept literal) + drops from outputs
function connect(graph, from, fromPort, to, toInput): OpGraph; // ONE wire per port: replaces, keeps the literal
function disconnect(graph, to, toInput, from?: { node; port? }): OpGraph; // gives the port its literal back
function setLiterals(graph, id, patch): OpGraph; // a wired port keeps its wire, stores the literal beside it
function mapWires(node, f): GraphNode; // re-point or cut every wire of a node
function moveNode(graph, id, x, y): OpGraph; // canvas layout in meta.x / meta.y
function setDisabled(graph, id, disabled): OpGraph;
function setOutput(graph, id, isOutput): OpGraph;
```

## Channels: many upstreams into one node

A port holds one wire, so many upstreams come in on a **channel set** (`variadic.ts`): ports `<set>.1 … <set>.N`, one
wire (or literal) each, every one written down (an empty channel is an explicit `null`), so the node's port list IS
its shape and its channel count is its channel keys — there is no separate count to keep in step.

```ts
interface VariadicPortSet { id; name; type: PortType; min?; max?; count? }   // declared on the OpDef
variadicPortId("tracks", 2) === "tracks.2";  // 1-based; parseVariadicPortId recovers { set, index }
variadicCount(node, set)                     // the highest channel number the node has
expandedInputs(def, node): Port[]            // fixed inputs + every set's channels — what an editor draws
orderedBindings(node, set) / connectedBindings(node, set) / orderedValues / channelValues
wiresInto(node, port)                        // a port's one wire, or a set's channel wires in order
settingsFrom(inputs, dataPorts)              // a node's settings from its resolved ports

addChannel(graph, id, set)                   // "+ Channel": one empty channel at the end
appendChannel(graph, from, fromPort, to, set)  // add a channel and wire it: a wire dropped on "+ Channel" (one edit)
removeVariadicPort(graph, id, set, i, { detach })  // "×": remove channel i; the ones above close up
removeChannelFrom(graph, to, set, from)      // "×" on the channel wired from `from`
setVariadicCount / insertVariadicPort / moveVariadicBinding / connectVariadic / disconnectVariadic / setVariadicBindings
```

**Where the order is the meaning** (a layer stack, a signal chain), the channel number states it. **Where it is
not** (a mixer sums, a group unions, a timeline's clips carry their own start), the op reads its channels as a set
and orders by the data; the numbers are still there and harmless. A shrink removes the highest-numbered channels and
never renumbers the rest; a shrink over a wired channel throws unless `{ detach: true }`.

**Declared shape** — a graph as the one document shape every editor file has, `{ "format":
"commandagi-document", "kind": "nodegraph", "body": <the graph> }` (`docs/formats.md`). A node graph's file is code
(`<name>.opgraph.tsx`), and the code layer builds this shape in memory with
`graphToDocument(graph, "nodegraph")` / `graphFromDocument(document)` (`package/nodes.ts`).

---

## The invariant every domain honors

**The graph is the source of truth; the domain UI is a projection of it.** A canvas, a timeline, a
piano-roll, a mixer are all VIEWS over the same `OpGraph`. Editing the UI mutates the graph (via
`mutate.ts`); rendering the UI reads `evaluateGraph`'s outputs. No domain stores authoritative state
outside the graph.

## Each domain, mapped onto the substrate

| Domain                 | Nodes (`type`)                                                                                                         | Edges / port types                                                                | Terminal `outputs`                 | UI is a VIEW of…                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| **3D** (what a `.3d.tsx` declares) | features (extrude, fillet, pattern, `code`, …), datum `plane`s, parameter `input`s, `3d.<field>` document nodes       | parameter wires on whole ports; feature → feature refs stay ids in the ports       | the stage graph's `output` taps    | the feature tree + 3D viewport (`ThreeDDocument`)            |
| **Stage** (instance)   | `group` / `resolution` / `solver` / `couple` / `source` / `output` — the half of 3D's graph DOWNSTREAM of the geometry | `"bundle"` wires carrying members, each with every representation of itself       | viewport / export / reference taps | the node dock's continuous DAG + the Studio → Dynamics panel |
| **Draw** ("3D for 2D") | 2D ops → raster/vector layers; **paint brushes are nodes**; fills, booleans, filters, transforms                       | `"raster2d"` / `"vector2d"` between ops; layers are the composite's channels      | the composited canvas              | the layer stack + canvas                                     |
| **Video**              | clips, effects, transitions, tracks                                                                                    | `"frames"` (+ `"audio"`) between nodes; tracks and clips are channels             | the program-out frames             | **the Timeline is a VIEW of the graph**                      |
| **Music** (new)        | instruments, MIDI clips, effects, mixer channels                                                                       | `"midi"` → instrument → `"audio"`; effects chain `"audio"`; the master sums its channels | the master bus audio        | **piano-roll + mixer are VIEWS**                             |

The shape is identical in every row: nodes carry one map of ports, edges are wires held by ports, a per-domain registry
gives node types meaning, and one `evaluateGraph` rebuilds the terminal outputs incrementally.

---

## Reference integrations in the private platform

Each domain builds a registry of `OpDef`s and a thin document layer over the shared substrate.
The paths below describe private platform consumers, not files required by this standalone package.

| Workstream           | package dir                 | UI ownership                       | Builds                                                                |
| -------------------- | --------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| **Substrate** (this) | `graph/` | —                                       | the shared core (this module) + `GRAPH.md`                            |
| **Draw**             | `packages/applets/draw`             | app-owned UI in `packages/applets/draw/src/ui`      | 2D raster/vector op registry; brushes-as-nodes; "3D for 2D"           |
| **Video**            | `packages/applets/video`        | app-owned UI in `packages/applets/video/src/ui` | clip/effect/transition/track op registry; Timeline as a graph view    |
| **Music**            | `packages/applets/music`        | app-owned UI in `packages/applets/music/src/ui` | instrument/MIDI/effect/mixer op registry; piano-roll + mixer as views |

3D (`packages/applets/3d-design`) and its dynamics graph are reference **instances** the substrate was distilled
from, not part of the shared package itself.

## The stage graph — the substrate used past the geometry

[`stage/graph.ts`](../stage/graph.ts) is the instance worth reading before building a new domain, because
it shows the substrate carrying something other than a document's own content. Its wires carry **bundles**
of MEMBERS — physical things, each holding every _representation_ of itself along a scale ladder (`lumped →
organism → organ → tissue → cell → molecular → quantum`) crossed with a representation kind (`brep / mesh /
medial / volume / particles / field / atoms / state`).

Three properties fall out of doing this on the substrate rather than in a sidecar table, and they
generalize to any domain with a "then what happens to it" half:

1. **Chaining fixes order.** A node chain is the statement "constraints settle, then contact resolves,
   then what hangs off the settled thing deforms". A many-to-many table cannot say it.
2. **Routing replaces rebuilding.** A `resolution` node re-points members at a different description of
   themselves, so switching fidelity moves a wire. Finer levels are deferred keys — declaring one costs
   nothing until something routes there.
3. **Unsatisfiable is loud.** A member with no representation at the requested level is a NAMED error on
   the node, never a silent substitution. `"at-most"` is a declared selection policy, and what it picked
   is reported per member.

`stagePlan(graph, ctx)` compiles it to an ordered plan the runtime executes. `evaluateGraph` does the
topology, cycles and memoization — the domain wrote only its `OpDef`s.

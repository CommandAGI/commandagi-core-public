// THE STAGE GRAPH — what happens to a document's objects AFTER the ops that produced them.
//
// An op-graph answers "what is this thing?" and stops at the last op. Everything downstream — which
// objects are simulated together, in what order, at what fidelity, and what finally reaches a viewport or
// an export — used to live in a FLAT SIDECAR (3D's `DynamicsSpec.bindings`: a many-to-many table of
// feature × solver). A table cannot express ordering, cannot express "these things travel together", and
// cannot express "the same thing, described three different ways". So it could not express a body.
//
// The stage graph is the missing half, and it is DOMAIN-NEUTRAL — which is why it lives here in
// `@commandagi/document` beside the op-graph substrate rather than inside any one app. Draw compiles a page's
// composite through it, Video its clips, Music its voices, EDA its nets, 3D its solids, and the geo
// studio its trials; none of those is more entitled to own the vocabulary than the others. NOTHING in
// this file names a domain: the two places a domain's own knowledge is genuinely needed —
// "what is behind this id" and "how is this notation read" — are HANDED IN through {@link StageCtx}
// ({@link FeatureReader}, {@link StructureReader}) rather than compiled in.
//
// It is an ordinary `@commandagi/document/graph` OpGraph over a per-domain registry, so it gets
// topology, cycle detection, dirty-rebuild memoization and the Blender-style node dock for free. Its
// nodes are:
//
//   group       fan-in of feature ids and upstream bundles → ONE `bundle` connection. This is the
//               "objects produced by the ops join here and travel as one wire" block.
//   produce     OBJECTS THAT DID NOT EXIST BEFORE THIS NODE. A `group` can only gather things that are
//               already somewhere — features in this document, or a literal member list someone typed.
//               A `produce` node CONSTRUCTS its bundle from an authored program: "this region, at these
//               parameters, is these objects". It is what makes the upstream half of a stage graph a
//               definition DAG instead of an assumption that a CAD feature tree is sitting behind it.
//   structure   OBJECTS READ OUT OF A NOTATION. The other half of `produce`: a definition that is
//               arithmetic over parameters is a program in `./expr.ts`, and a definition written in a
//               LANGUAGE — a SMILES string, a netlist, a structure file — is a parse, which that
//               interpreter cannot express and must not be widened to. The reader is handed to the
//               evaluation (`StageCtx.readers`), so this file stays domain-agnostic and a missing reader
//               is a named error rather than an empty bundle.
//   expand      one member OUT of the bundle, many members IN — a nation into its firms, a rib cage into
//               its ribs. See the note below on why this is NOT `resolution`.
//   aggregate   many members in, one member out — the same operation read backwards.
//   resolution  a bundle in, the SAME bundle out, but each member now exposes a different
//               REPRESENTATION of itself (b-rep surface / detailed mesh / medial centerline tree /
//               voxel volume / discrete cells / atoms / a lumped state variable). This is the routing
//               block that makes multi-level resolution a wire, not a rewrite.
//   solver      a bundle in, the same bundle out, now GOVERNED by one dynamics family. Chaining solver
//               nodes is what fixes their evaluation order — the thing the flat table could never say.
//   couple      two bundles at DIFFERENT scales in, both out — the explicit exchange between levels
//               (organ pressure ↔ vessel wall strain, tissue strain ↔ molecular binding rate).
//   source      an emitter/boundary condition (a heat source, an inflow, a field) feeding solvers.
//   code        ARBITRARY LOGIC AUTHORED IN THE DOCUMENT. A subsystem whose behaviour is four equations
//               does not need a solver family compiled into this repo — it is a node, written in the
//               capability-free expression language of `./expr.ts` (read its header for the trust model).
//               It can compute one value for the whole bundle, or per-member QUANTITIES that ride the wire.
//   router      WHICH DOWNSTREAM STAGES ENGAGE, decided in the graph instead of by the TypeScript that
//               built it. It reads the level the bundle was routed to (and any signals wired in), matches
//               its declared cases, and turns the nodes they name on or off. "Off" is the substrate's OWN
//               `disabled` flag — see `./routing.ts`; there is deliberately no second mute concept.
//   choose      MANY BUNDLES IN, ONE OUT, picked by a CATEGORICAL signal. A router decides what RUNS; a
//               chooser decides which VALUE FLOWS. See "GATING IS NOT SELECTION" below — they are two
//               operations, they are two node types, and the second one derives the first.
//   container   A SUBGRAPH — nodes that live INSIDE this node instead of beside it. Its inner graph is a
//               value in its own params, so a detailed subsystem is ONE box in the parent, the parent's
//               routers cannot reach into it, and nothing inside it can name anything outside it. Given a
//               `maxSteps` it is also the domain's ONE loop — see "THE FOLD" below. See "CONTAINMENT".
//   inlet       the container's boundary, seen from the inside. `inlet` republishes whatever arrived on
//   outlet      the enclosing container's ports (and the container's CLOCK); `outlet` is what leaves it
//               (and carries the loop's DONE test). NOTE the two words: an `output` leaves the DOCUMENT,
//               an `outlet` leaves the CONTAINER. Different edges, different nodes, and a container may
//               hold both.
//   output      the terminal tap. What the viewport renders, what an export writes, what another file
//               consumes. Geometry that reaches no output does not leave this document.
//
// The last two are the generalization of a mistake worth naming. `bio/body-stage-graph.ts` used to decide
// in TypeScript which stages to instantiate, and to hard-code each subsystem's equations in a solver: the
// document could not show you the decision, and you could not change it without a deploy. A `router` makes
// the decision a node, and a `code` node makes the equations a node — so the graph is the whole story.
//
// A bundle MEMBER is a physical thing (`organ:heart`), not a mesh. It carries EVERY representation of
// itself; a `resolution` node picks which one is live downstream. That indirection is the whole point:
// the heart is one member whether you are drawing its b-rep shell, running its 40k-tet contraction, or
// integrating one lumped elastance ODE — so a solver stage can be re-pointed at another fidelity by
// moving one wire instead of rebuilding the scene.
//
// Scale is a VOCABULARY, not one number. `organ` and `firm` are rungs on different ladders and comparing
// them is arithmetic on incommensurable things; `device` and `molecular` are rungs of ONE refinement and
// refusing to compare them makes the electronic ladder unusable. Both facts are held by the same
// mechanism: a ladder may declare that its fine end CONTINUES into another at a named rung, and
// comparability is membership of a resulting chain. See {@link LADDERS} — it is one declaration, checked at
// load, with no per-call escape hatch, and the argument for why it cannot be turned into one. A ladder may
// also join NOTHING and say so: {@link MEDIA_SCALES} is an island, because a rendered frame is not a coarse
// description of matter and nothing on any other ladder is what a frame turns out to be made of.
//
// ── RE-DESCRIPTION IS NOT POPULATION CHANGE ─────────────────────────────────────────────────────────
//
// Those are two different questions and this graph keeps them in two different node types, because the
// substrate used to conflate them and the conflation is only invisible while every domain happens to be
// anatomy.
//
//   `resolution` asks HOW IS THIS THING DESCRIBED. Strictly 1:1 — the same members come out as went in,
//   each pointing at another representation OF ITSELF. The heart as a shell, as 40k tets, as one lumped
//   ODE is one heart three ways, and a member with no rung at the requested level is a named error.
//
//   `expand` / `aggregate` ask WHAT THINGS ARE THERE. The count changes. A nation at firm scale is not
//   one nation drawn in more detail; it is a different and larger population, and every firm is a thing
//   the coarse description did not contain. Likewise a rib cage at organism scale is ONE object, not
//   twenty-four objects rendered coarsely.
//
// Overloading `resolution` with the second meaning would have been the easy move and it is precisely the
// silent-substitution failure this file is otherwise built to prevent: "route to firm" would sometimes
// return the same members and sometimes return a thousand different ones, `couple` would match ids that
// mean different things, and no reader could tell which had happened. So they are separate nodes, an
// expanded/aggregated member records its {@link MemberLineage}, and `couple` reports an identity match and
// a lineage match as two different lists (see {@link CouplingLink}).
//
// ── GATING IS NOT SELECTION ─────────────────────────────────────────────────────────────────────────
//
// `router` and `choose` look adjacent and are not. A router decides WHICH NODES RUN: it names node ids and
// writes the substrate's `disabled` flag on the ones no matching case enabled. A chooser decides WHICH
// VALUE FLOWS: many bundles arrive, one leaves, and the one that leaves is named by a CATEGORICAL signal.
// Conflating them is how a graph ends up with a "switch" that sometimes means a mute and sometimes means a
// multiplexer, and a reader can never tell which from looking at it.
//
// They are not independent either, and pretending they were would have been the real bug. A chooser that
// only forwarded a value would leave the branches it did NOT pick still running: `stagePlan` collects every
// live `solver` node in the graph, so the discarded alternative's dynamics would be in the plan and the
// runtime would step them. "Choose which dynamics apply" would silently mean "run all of them and render
// one". So a chooser DERIVES a gate from what it did not pick, and that gate is the router's own mechanism,
// not a second one: the case roots it passed over, plus everything upstream that exists only to feed them
// ({@link import("./routing.js").gatedCone}), are `disabled` by the same {@link routeGraph} pass that
// applies a router's decision, and both appear in {@link StagePlan.routing} so a view can say WHY a stage
// is absent. The composition rule, stated once: a router names the set; a chooser computes the set from a
// case it did not take.
//
// The branches are still EVALUATED — evaluating is not running. A node's `evaluate` cannot un-evaluate its
// upstreams, and that is fine: evaluating a solver stage only stamps `governedBy` onto members, while the
// physics happens in the runtime from the compiled plan. It is also load-bearing, because a chooser checks
// that its cases are genuinely ALTERNATIVES (same member ids on every branch) and cannot check what it has
// not seen. The waste is one pass over member records; the thing avoided is a scene that quietly simulates
// the option the author rejected.
//
// ── CONTAINMENT IS A SUBGRAPH IN PARAMS, NOT A PARENT POINTER ───────────────────────────────────────
//
// `OpGraph` is a FLAT node map and this package does not own the substrate, so "a node that contains other
// nodes" has exactly three possible shapes. Two of them do not work:
//
//   • A `parent` field on contained nodes. The contained nodes are still in the one flat map, so
//     `evaluateGraph` still evaluates them as top-level nodes — the container would either double-evaluate
//     them or be decorative. Worse, nothing stops a wire crossing the boundary in either direction, so
//     there IS no boundary: no inlets, no outlets, and "gate the container" cannot mean anything crisp
//     because the inside is reachable around the outside. Making it real needs `evaluateGraph` to skip
//     owned nodes — a `@commandagi/document` change, which is not ours to make.
//   • Promoting `meta.groups` + `collapseGroups`. That machinery is explicitly a DISPLAY projection: the
//     header of `./routing.ts` promises group membership has no effect on evaluation, because
//     collapsing the circulatory cluster must be a way of LOOKING at the document, not a way of changing
//     it. Giving it semantics would make a view action change the result. It stays what it is.
//
//   • What is actually done: the container node OWNS its subgraph as an ordinary value in its own params.
//     This is not an invention — it is the shape `@commandagi/document/graph`'s own `evaluateInstance`
//     already uses for a nested document, with the sub-graph stored inline instead of loaded from a
//     package ref.
//
// Everything the shape has to answer, answered:
//
//   PORTS. A container's ports are FIXED by its `OpDef` (`in`, `signals` → `out`, `plan`), because the
//   registry defines ports per TYPE and the node dock renders them from the def — there is no per-node
//   port list to be had here. The mapping to inner nodes is explicit instead of positional: an `inlet`
//   node republishes what arrived at the boundary, and the single `outlet` node is the bundle that
//   leaves. Zero outlets or two outlets is a named error, never a guess about which one was meant.
//
//   GATING. `disabled` on the container switches off everything inside it, in one flag, because the inside
//   is not separately addressable — that is the point of a boundary. The scene flows PAST a muted
//   container (`STAGE_BYPASS.container`), for the same reason it flows past a muted solver: muting "run
//   these stages" must not delete the thing they were going to run on. A router in the PARENT can gate the
//   whole container; a router INSIDE routes only its own subgraph, and a parent router naming an inner id
//   gets the existing "decides for node(s) that are not in this graph" error — containment is exactly what
//   makes a router's domain stop somewhere.
//
//   NESTING + CYCLES. Containers nest, and a cycle across a boundary is not expressible: an inner binding
//   can only name an inner node id, and the parent's map does not contain them, so there is no pair of
//   nodes that can reference each other across the wall. The one remaining shape — a container whose
//   params point at themselves — is not a document at all: no serialized graph can express it, and the
//   substrate's own structural hash walks params before any of this code runs, so it never reaches
//   `evaluate`. What is genuinely reachable is honest nesting that goes too far, and {@link
//   MAX_CONTAINER_DEPTH} makes that a named error on the offending node. The same cap bounds cost: each
//   level multiplies the evaluation work, so the depth is small on purpose.
//
//   MEMOIZATION. The outer cache still works and is what makes containers cheap: a container's structural
//   hash is a canonical hash of its params, which INCLUDE the whole subgraph, so an untouched container is
//   an ordinary memo hit and its inside never runs, while any inner edit invalidates it and its
//   descendants. The inner evaluation deliberately carries NO cross-call cache — an `inlet` reads its value
//   from the evaluation context rather than from an input, so its structural hash cannot see the boundary
//   change, and a cache would hand back the previous container's bundle. The outer memo already covers the
//   only case a cache would have helped with.
//
// ── THE FOLD: TIME IS A VALUE, AND THE LOOP IS THE CONTAINER ────────────────────────────────────────
//
// A `container` given a `maxSteps` becomes a TEMPORAL container: it evaluates its subgraph repeatedly,
// feeding each iteration's result back in as the next iteration's boundary, until a `done` test holds or
// the step ceiling is reached. It is a FOLD, and the thing that makes it one is that its FOUR PORT SETS
// ARE THE SAME SET:
//
//        outer in ──▶│ inlet ─▶ … inner graph … ─▶ outlet │──▶ outer out
//                    │   ▲                            │    │
//                    │   └────────── feedback ────────┘    │
//
//   • the container's INPUTS   seed iteration 0,
//   • the `inlet`'s OUTPUTS    are what an iteration reads,
//   • the `outlet`'s INPUTS    are what an iteration produced — and become the next iteration's inlet,
//   • the container's OUTPUTS  are the outlet's values at termination.
//
// All four carry `bundle` + `signal`, in that order. That symmetry is the LOOP INVARIANT — a fold whose
// accumulator type differs from its seed type is not a fold — so it is CHECKED rather than assumed:
// {@link assertBoundarySymmetry} runs inside `createStageRegistry()` and refuses to build a registry in
// which the four sides have drifted apart. Each side additionally carries exactly ONE port that is NOT
// loop-carried, and those are the only asymmetries the check permits ({@link LOOP_CONTROL_PORTS}):
// `inlet.time` (the clock, published INTO the loop), `outlet.done` (the test, read OUT of it) and
// `container.plan` (the compiled inner plan, read by the compiler rather than by another node).
//
// WHAT THIS SUBSUMES, and what it does not:
//
//   • TIME STOPS BEING AMBIENT. `inlet.time` publishes `{ step, time, dt }` as an ordinary signal, so an
//     inner expression reads the clock the way it reads anything else. A step ceiling can be written as
//     `maxSteps: 4` OR as a `code` node comparing `signals.time.step` and wired into `done`; the two are
//     the same statement and the tests assert they give the same answer.
//   • RATE IS THE FOLD. A stage's `substeps` — "run this n times per world step" — is a one-stage loop
//     with the graph erased. It survives as SUGAR for exactly that (see {@link SolverParams.substeps}),
//     but it is no longer an independent mechanism: a stage's compiled rate is the PRODUCT of its own
//     `substeps` and the iteration count of every temporal container enclosing it. Nesting a 3-step
//     container inside a 4-step one is a stage at rate 12, which is what multi-rate integration IS —
//     and the outer-to-inner value flow is the coupling, with no rate-comparability rule to state.
//   • STATE BECOMES THE VALUE ON THE WIRE. A container's iteration reads only its boundary, so a fold is
//     deterministic and memoizable for free rather than by assertion — the outer memo still covers the
//     whole container because its subgraph and its loop params are all in its structural hash.
//
//   • IT DOES NOT SUBSUME THE SOLVER SCHEDULE, and pretending otherwise would be the one real lie here.
//     This module never steps anything: a `solver` node's `evaluate` stamps `governedBy` and nothing more,
//     so a fold folds GRAPH values — bundles, member quantities, signals — and not the state of a Rapier
//     world or a Verlet neighbour list, which do not exist at compile time. A `done` over live physics is
//     therefore not expressible and must not be faked; what reaches the runtime is the compiled RATE, and
//     a convergence test over solver state belongs to the `CouplingBus` a domain's runtime owns
//     (`packages/domain/sim-core/stage-runtime.ts` is the one that exists), one layer down. See that file's
//     header for where exactly the line falls and why it is a real line.
//
// ── WHY THE VALUE ON A WIRE IS DATA, AND NOT AN OPAQUE STATE HANDLE ─────────────────────────────────
//
// The tempting move, once state is the thing going round a loop, is to let a wire carry a HANDLE to a
// solver's native world — immutable by contract, compared by identity — so the graph layer stays stateless
// while a Rapier world or a Verlet neighbour list survives the boundary. It is refused, and the reason is
// a property of the substrate rather than a preference:
//
//   `evaluateGraph` memoizes on a node's type, its params, and the HASHES OF ITS UPSTREAMS. It never
//   hashes the values on its wires. So a handle whose contents change in place changes NOTHING the cache
//   can see: the hash is identical, the memo hits, and the node hands back the outputs it computed
//   against the previous contents. The failure is silent, it is a stale frame rather than an error, and
//   it appears only when a cache happens to be passed in — i.e. in the dock and not in the tests.
//
// "Immutable by contract" is the whole problem: a contract is what a reviewer enforces, and the thing it
// would have to enforce is that no line anywhere in any solver ever writes through a pointer it holds.
// Nothing structural stops that. Freezing does not (a `Float32Array`'s elements are not frozen, and a WASM
// world is not a JS object at all), copy-on-write does not (it is the data copy the handle existed to
// avoid), and a generation counter folded into the hash only moves the problem to "who bumps it".
//
// So the split is drawn where it can be enforced instead of promised: the graph folds DATA and the
// runtime schedules SOLVERS. See `packages/domain/sim-core/stage-runtime.ts` for the measurement behind it — purity on the
// molecular path costs 3-4x per substep for the neighbour list alone and 413x to reconstruct honestly.
//
// TERMINATION IS BOUNDED THREE TIMES OVER, because a `done` that never fires must not hang the dock:
// `maxSteps` is MANDATORY for any loop (a `done` wire without one is a named error — a test with no
// bound), it may not exceed {@link MAX_LOOP_STEPS}, and every container in one evaluation shares a single
// {@link MAX_LOOP_ITERATIONS} fuel counter so that NESTING cannot multiply its way out of the bound.
// Running the full `maxSteps` with a `done` wired is an ERROR naming the container, never a silent stop:
// the author stated a termination condition, it did not hold, and returning the non-converged state as
// though it had converged is exactly the silent substitution the rest of this file exists to prevent.
//
// PURE: no kernel, no DOM, no solver runtime. `stagePlan()` compiles the graph to an ordered plan; the
// SimWorld executes that plan. This module never steps anything.

import {
  createOpRegistry,
  literals,
  orderedValues,
  upstreamIds,
  wiresInto,
  variadicPortId,
  wire,
  wireOf,
  type VariadicPortSet,
  evaluateGraph,
  type EvaluateResult,
  type GraphNode,
  type OpDef,
  type OpGraph,
  type OpRegistry,
  type Port,
  type PortBinding,
  type PortType,
} from "../graph/index.js";
import {
  createBudget,
  evalProgram,
  parseExpression,
  toExprData,
  type Budget,
  type ExprData,
  type ExprEnv,
  type Program,
} from "./expr.js";
import { applyGating, gatedCone } from "./routing.js";

// ── Scale + representation: the two axes a member can be described along ─────────────────────────────

/**
 * WHAT SIZE OF THING is being modelled, on the PHYSICAL ladder. Ordered coarsest → finest;
 * `indexOfScale` uses that order for the `"at-most"` resolution policy. This is not a mesh LOD: moving
 * down it changes which CONSERVATION LAWS apply, not just the triangle count.
 */
export const PHYSICAL_SCALES = [
  /** No spatial extent at all — one state vector for the whole thing (a Windkessel chamber, an organ ODE). */
  "lumped",
  /** The whole body / assembly as a single articulated object. */
  "organism",
  /** Individually named organs and structures. */
  "organ",
  /** Continuum tissue — the FEM/PBD scale where strain, stress and perfusion live. */
  "tissue",
  /** Discrete cells as agents. */
  "cell",
  /** Atoms and bonds. */
  "molecular",
  /** Electronic structure — orbitals, densities, fields over them. */
  "quantum",
] as const;

/**
 * The ECONOMIC ladder — a second, unrelated ordering.
 *
 * Aggregation of DECISION-MAKING UNITS, not of matter. A firm is not "finer" than an organ in any sense
 * that means anything: they are rungs on different ladders, and a policy that compared them would be
 * arithmetic on incommensurable things that happens to typecheck. See {@link sameLadder} — the
 * `"at-most"` resolution policy refuses to cross ladders rather than silently producing a number.
 */
export const ECONOMIC_SCALES = [
  /** Supranational — a trade bloc, a currency union, an alliance. */
  "bloc",
  /** A sovereign state. The rung essentially all macro data is published at. */
  "nation",
  /** A subnational region, province or metropolitan area. */
  "region",
  /** A ministry, regulator, central bank or other state organ acting as one agent. */
  "agency",
  /** A firm — the unit that holds a balance sheet and makes production decisions. */
  "firm",
  /** A household — the unit that holds income and makes consumption decisions. */
  "household",
  /** One person. */
  "individual",
] as const;

/**
 * The ELECTRONIC ladder — and the reason ladders needed a JOIN rather than a third island.
 *
 * Rungs of ELECTRICAL DESCRIPTION: what an equation is written over. A system is several boards; a board
 * and a die are the two SUBSTRATE rungs (a die being the smaller); a net is one equipotential domain across
 * a substrate; a component is one placed part or cell; a device is ONE junction. A PCB and an IC are the
 * SAME ladder entered at different rungs — which is the whole reason this is one vocabulary and not two
 * apps, and why the two substrate rungs sit together instead of being ordered by what physically contains
 * what (see `die` below).
 *
 * Unlike physical-vs-economic, this ladder does NOT stay separate at its fine end. A transistor's device
 * physics IS the physics of a doped lattice, and below that of orbitals: `device` → `molecular` → `quantum`
 * is one continuous refinement, not a change of subject. So the ladder DECLARES that it continues into the
 * physical one at `molecular` — see {@link LADDERS} for what a continuation asserts and what stops it from
 * being used to argue that an organ is comparable to a firm.
 */
/**
 * The MECHANICAL ladder — aggregation of MANUFACTURED MATTER.
 *
 * The physical ladder is biology-shaped, and that was invisible until a CAD document needed a rung. Its
 * coarse names describe living structure (`organism`, `organ`, `tissue`), and while a CAD assembly does
 * technically fit `organism` — "the whole body / assembly as a single articulated object" — an author
 * modelling a gearbox should not have to describe it as an organism to say which rung it is at. A
 * vocabulary that only reads correctly if you translate it is not a shared vocabulary.
 *
 * So this is a ladder of its own, exactly as {@link ELECTRONIC_SCALES} is, and it JOINS the physical one
 * for the same reason: below a modelled feature there is no longer any manufacturing, only material. A
 * part's stress field, its fatigue, its thermal expansion are all continuum questions, and the physical
 * ladder already has the rung for that.
 *
 * It continues at `tissue` rather than at `molecular` (where the electronic ladder joins) because a
 * mechanical design's next finer description really is a continuum, not a lattice: FEM lives at `tissue`
 * and is the answer to almost every question asked one rung below a feature. A design that genuinely
 * needs the lattice — a fatigue-crack or a grain-boundary study — reaches `molecular` through `tissue`,
 * which is the correct ordering rather than a shortcut around it.
 */
export const MECHANICAL_SCALES = [
  /** A complete working mechanism: a vehicle, a robot, an appliance. Several assemblies that move. */
  "machine",
  /** Several parts mated into one unit — the rung an assembly document and a mate solve sit at. */
  "assembly",
  /** One manufactured piece. The rung a CAD PART FILE sits at, and what a BOM line names. */
  "part",
  /** One modelled feature: a hole, a pocket, a fillet, a boss. The finest MANUFACTURING description. */
  "feature",
] as const;

export const ELECTRONIC_SCALES = [
  /** Several boards wired together — a product, a rack, an instrument. */
  "system",
  /** One substrate: a board, a panel, an interposer. The rung a PCB design sits at. */
  "board",
  /**
   * One monolithic substrate and its mask layout — the rung an IC design sits at.
   *
   * Placed here, with the other SUBSTRATE rung, rather than below `component` where a containment reading
   * would put it (a packaged part does hold a die). The containment reading does not survive use: a die
   * design's own subject is the die, and its nets and cells are things INSIDE it, so a `die` rung finer
   * than `component` would make an IC coarser than nothing it contains and every route over one refuse.
   * A die is simply a smaller substrate than a board, and the silicon inside a part on a board is its own
   * design at this rung — which is exactly the hierarchy that makes a PCB and an IC one graph.
   */
  "die",
  /** One electrical net — an equipotential domain, the subject of a routing or signal-integrity solve. */
  "net",
  /** One placed part or cell: a symbol on the schematic, a footprint on the board, an entry in the BOM. */
  "component",
  /** ONE device: a transistor, a diode junction, a single lumped R/C/L. The rung a compact model solves at. */
  "device",
] as const;

/**
 * The MEDIA ladder — rungs of a COMPOSITED WORK, and the ladder that deliberately joins nothing.
 *
 * ── WHAT A RUNG IS HERE, WHICH IS THE ONLY THING THAT MADE THIS LADDER POSSIBLE ────────────────────
 *
 * The obvious media hierarchy is CONTAINMENT — a project holds sequences hold clips produce frames hold
 * pixels — and containment is exactly what a rung is NOT. The electronic ladder already had to say this
 * once (see `die` above: a packaged part does contain a die, and ordering the two by containment made
 * every route over an IC refuse). A rung is WHAT AN OPERATION AT THIS RUNG IS WRITTEN OVER. Read that
 * way, a media document has four, and only four:
 *
 *   `composition`  the whole work as ONE object — a duration, an output size, a frame rate, a mix.
 *                  Every quantity here is a SUMMARY of everything below it.
 *   `sequence`     an ordered ARRANGEMENT that composites as one: a video track, a drawing's layer, a
 *                  deck's page run. Operations are ordering, z, opacity, blend, gain, mute — governors
 *                  over what sits on the strand. No geometry and no samples.
 *   `shot`         ONE PLACED PIECE of content: a clip on a timeline, a shape on a layer, a page in a
 *                  deck. Operations are trim, in/out, transform, transition, style — written over the
 *                  PLACEMENT. Still no samples. (Named for the film term because a timed work is the
 *                  general case; a drawn shape and a slide sit at this rung for the same reason.)
 *   `frame`        SAMPLES. One composited instant, one rasterized stratum, one decoded stream, described
 *                  as a lattice. This is where the equations stop being written over spans and start being
 *                  written over pixels — see the `raster` kind below.
 *
 * ── THE TWO THINGS THAT ARE DELIBERATELY NOT RUNGS ────────────────────────────────────────────────
 *
 * PROXY / PREVIEW QUALITY IS NOT A RUNG. Half-resolution playback is the first thing anybody reaches for
 * when they hear "multi-level resolution", and it is not a re-description: `resolution` selects by LEVEL
 * (optionally narrowed by KIND), so two descriptions at one level and kind are indistinguishable to it and
 * a "proxy" rung would mean "the same description, cheaper" — the one thing this node type is not for.
 * What a proxy actually is is a COST, and the substrate already has that mechanism: give a `resolution`
 * node a {@link ResolutionParams.budget} in samples and what does not fit routes one rung COARSER, i.e. a
 * clip nobody can afford to decode falls back to its schedule. That is a declared selection policy, and
 * what it picked is reported per member — which a quality knob never was.
 *
 * THE POPULATION IS NOT A RUNG EITHER. A composition's sequences, a sequence's shots and a shot's frames
 * are MORE THINGS, not finer descriptions of one thing, so walking down them is `expand`/`aggregate` and
 * never `resolution` — the same distinction that keeps a rib cage from being twenty-four objects rendered
 * coarsely. A `shot` genuinely does have a finer description OF ITSELF (its own content, sampled), and
 * that is the 1:1 route this ladder exists to make expressible.
 *
 * ── NO CONTINUATION, STATED RATHER THAN OMITTED ───────────────────────────────────────────────────
 *
 * The test in {@link LADDERS} is that a continuation asserts the finer rung describes the SAME SUBSTANCE
 * and the coarser rung's quantities are SUMMARIES of it. Below `frame` there is nothing on any other
 * ladder that a frame is a summary of: an image is not a coarse description of the molecules of anything,
 * and the light that made it is not in the document. Declaring one anyway would fix a global ordering in
 * which `frame` ranks against `organ` and `board`, which means nothing. So this ladder ends where it ends.
 */
export const MEDIA_SCALES = [
  /** The whole timed work as one object: a project, a document, an imported asset read as a finished work. */
  "composition",
  /** One ordered arrangement that composites as a unit — a track, a layer, a page run. */
  "sequence",
  /** ONE placed piece of content — a clip, a shape, a page — described by its placement, not its samples. */
  "shot",
  /** One instant, described as SAMPLES: a composited frame, a rasterized layer, a decoded stream. */
  "frame",
] as const;

/**
 * ONE ordered vocabulary of scale, and — optionally — the vocabulary its FINE END continues into.
 *
 * ── WHY A CONTINUATION EXISTS AT ALL, AND WHY IT CANNOT BE ARGUED INTO EXISTENCE ELSEWHERE ─────────
 *
 * `sameLadder` used to be ladder-name equality, and that refusal is the thing this file most needs to keep:
 * comparing an organ to a firm is arithmetic on incommensurable things that happens to typecheck. But
 * flat refusal was ALSO wrong in one specific place. `device` → `molecular` is not a change of subject the
 * way `organ` → `firm` is; it is the same matter described more finely, and the finer description is what
 * PRODUCES the coarser one (a compact model's drain current is a summary of what the lattice does). A
 * substrate that refuses that comparison cannot express the one thing the electronic ladder is for.
 *
 * So a ladder may declare that it CONTINUES into another at a named rung, and comparability becomes CHAIN
 * MEMBERSHIP: two scales are comparable exactly when some ladder's chain (its own rungs, then the tail of
 * whatever it continues into) contains both. Four properties make that a mechanism rather than a loophole:
 *
 *   1. A continuation leaves a ladder's FINE END ONLY. There is no `from` field — it is always the last own
 *      rung — so a join cannot splice two vocabularies together in the middle, and cannot make a ladder
 *      "partly" comparable to another.
 *   2. The rungs a ladder OWNS stay disjoint across ladders (checked below, at module load). Every scale
 *      tag has exactly one home ladder, so {@link ladderOf} and {@link ladderNameOf} stay functions and a
 *      rung can never be quietly re-homed to make a comparison work.
 *   3. Comparability is chain membership and NOTHING ELSE. There is no per-call override, no
 *      `allowCrossLadder` option, no "compatible ladders" table consulted at comparison time. The only way
 *      to make two scales comparable is to declare a continuation, in this list, once, globally.
 *   4. A continuation is a CLAIM WITH CONSEQUENCES, and the consequences are immediate and visible.
 *      Declaring it fixes ONE global rank ordering over the joined chain ({@link indexOfScale}), so to make
 *      `organ` comparable to `firm` somebody would have to declare that the physical ladder continues into
 *      the economic one at a named rung — i.e. assert, in this list, that an `individual` is what a
 *      `quantum` turns out to be made of, and accept a numbering in which `bloc` is coarser than `lumped`.
 *      That is not an argument anybody can make quietly; there is nowhere to put it a reader would miss.
 *
 * THE TEST for adding one, stated so it does not have to be re-litigated: a continuation asserts that the
 * finer rung describes the SAME SUBSTANCE, and that the coarser rung's quantities are SUMMARIES of it. If
 * you cannot say what the coarse rung is a summary of, you do not have a continuation — you have a second
 * ladder, and it belongs in this list with no `continues` at all.
 *
 * WHAT A CONTINUATION DOES NOT BUY: transitivity. `organ` is comparable to `molecular` (physical chain) and
 * `molecular` is comparable to `device` (electronic chain), and `organ` is STILL NOT comparable to
 * `device` — because no single chain holds both. That is the correct answer and it is why comparability is
 * a chain rather than a graph reachability: a chain is a total order, and a total order is the only thing
 * "coarser than" can honestly mean.
 */
export interface ScaleLadderDef {
  /** The vocabulary's name — what every error message says so two ladders never read as one ordering. */
  name: string;
  /** This ladder's OWN rungs, coarsest → finest. Disjoint from every other ladder's own rungs. */
  rungs: readonly string[];
  /**
   * The ladder this one's FINEST rung continues into, and the rung it continues at. Absent for a ladder
   * that ends where it ends. See the header above for what declaring one asserts.
   */
  continues?: { ladder: string; at: string };
}

/** Every ordered vocabulary of scale in the system. A domain contributes one; ordering is WITHIN a chain. */
export const LADDERS: readonly ScaleLadderDef[] = [
  { name: "physical", rungs: PHYSICAL_SCALES },
  { name: "economic", rungs: ECONOMIC_SCALES },
  // The one declared continuation in the system. `device` is the electronic ladder's finest own rung, and
  // one rung finer than a compact device model is the doped lattice the physical ladder already calls
  // `molecular`. Nothing about this entry is EDA-specific machinery: it is one row in the same list the
  // other two ladders are rows in, and `stage-graph.ts` contains no other mention of electronics anywhere.
  {
    name: "electronic",
    rungs: ELECTRONIC_SCALES,
    continues: { ladder: "physical", at: "molecular" },
  },
  // NO `continues`, and that absence is the claim — see {@link MEDIA_SCALES}. A media document is a real
  // multi-rung subject (the same shot as a placement and as its samples is one thing described two ways),
  // and it is a subject that touches no other: nothing physical, economic or electronic is what a frame
  // turns out to be made of, so joining it anywhere would buy an ordering that means nothing.
  // The SECOND declared continuation. `feature` is the mechanical ladder's finest own rung, and one rung
  // finer than a modelled feature is the material it is cut from — which the physical ladder already
  // calls `tissue` (its continuum/FEM rung). Joining at `tissue` rather than `molecular` is the whole
  // content of the entry: a part's next finer description is a continuum, not a lattice.
  {
    name: "mechanical",
    rungs: MECHANICAL_SCALES,
    continues: { ladder: "physical", at: "tissue" },
  },
  // NO `continues`, and that absence is the claim — see {@link MEDIA_SCALES}. A media document is a real
  // multi-rung subject (the same shot as a placement and as its samples is one thing described two ways),
  // and it is a subject that touches no other: nothing physical, economic or electronic is what a frame
  // turns out to be made of, so joining it anywhere would buy an ordering that means nothing.
  { name: "media", rungs: MEDIA_SCALES },
];

/** Every ordered ladder a scale tag can belong to. A domain contributes one; ordering is WITHIN one. */
export const SCALE_LADDERS: readonly (readonly string[])[] = LADDERS.map((l) => l.rungs);

/**
 * The NAME of each ladder, positionally aligned with {@link SCALE_LADDERS}.
 *
 * These names are not decoration: they are the only thing that tells an author that `organ` and `firm`
 * are two different VOCABULARIES rather than two rungs of one ordering. Every message and every widget
 * label that mentions a level says which ladder it is on, because "no representation at household" reads
 * like missing data when the real mistake is that the document is not described in economic units at all.
 */
export const LADDER_NAMES: readonly string[] = LADDERS.map((l) => l.name);

/** Every scale tag, across every ladder. Ordering across the union is meaningless — see the ladders. */
export const SCALE_LEVELS = [
  ...PHYSICAL_SCALES,
  ...ECONOMIC_SCALES,
  ...ELECTRONIC_SCALES,
  ...MECHANICAL_SCALES,
  ...MEDIA_SCALES,
] as const;

export type ScaleLevel = (typeof SCALE_LEVELS)[number];

/** One ladder, resolved: its own rungs, its full chain, and the chain as a membership set. */
interface ResolvedLadder {
  name: string;
  own: readonly string[];
  /** Own rungs, then the tail of whatever this ladder continues into — coarsest → finest, no repeats. */
  chain: readonly string[];
  chainSet: ReadonlySet<string>;
}

/**
 * Resolve every ladder's chain and every rung's GLOBAL RANK, refusing a malformed declaration at module
 * load rather than at the comparison that trips over it.
 *
 * The rank is the thing a join makes non-obvious. Each ladder gets a base offset chosen so that its finest
 * own rung sits EXACTLY ONE STEP COARSER than the rung it continues at; the whole numbering is then shifted
 * so the coarsest rung anywhere is 0 (nothing may be negative, because -1 is the "unknown tag" answer that
 * every caller already tests for). The result is a single integer per rung on which "coarser than" is a
 * plain comparison — but ONLY between rungs {@link sameLadder} admits, exactly as before. Two rungs on
 * unrelated ladders can share a rank; that is meaningless and always was, which is what the guard is for.
 */
function resolveLadders(defs: readonly ScaleLadderDef[]): {
  ladders: ResolvedLadder[];
  ranks: ReadonlyMap<string, number>;
  home: ReadonlyMap<string, ScaleLadderDef>;
} {
  const byName = new Map<string, ScaleLadderDef>();
  for (const d of defs) {
    if (byName.has(d.name)) throw new Error(`two scale ladders are both named "${d.name}"`);
    if (d.rungs.length === 0) throw new Error(`scale ladder "${d.name}" declares no rungs`);
    byName.set(d.name, d);
  }
  const home = new Map<string, ScaleLadderDef>();
  for (const d of defs) {
    for (const r of d.rungs) {
      const other = home.get(r);
      if (other) {
        throw new Error(
          `the scale "${r}" is an own rung of both the ${other.name} and the ${d.name} ladders. A rung has ` +
            `exactly one home vocabulary — sharing one would make "which ladder is this on?" a guess, and ` +
            `a ladder that wants another's fine end should declare \`continues\` instead.`,
        );
      }
      home.set(r, d);
    }
  }
  for (const d of defs) {
    const c = d.continues;
    if (!c) continue;
    const target = byName.get(c.ladder);
    if (!target)
      throw new Error(`the ${d.name} ladder continues into "${c.ladder}", which is not a ladder`);
    if (target === d) throw new Error(`the ${d.name} ladder continues into itself`);
    if (!target.rungs.includes(c.at)) {
      throw new Error(
        `the ${d.name} ladder continues into the ${c.ladder} ladder at "${c.at}", which is not one of its ` +
          `own rungs (${target.rungs.join(", ")})`,
      );
    }
  }
  // Continuations must be acyclic: a cycle would make both "the chain" and "the base offset" undefined.
  for (const d of defs) {
    const seen = new Set<string>([d.name]);
    for (let c = d.continues; c; c = byName.get(c.ladder)?.continues) {
      if (seen.has(c.ladder))
        throw new Error(`scale ladder continuations form a cycle through "${c.ladder}"`);
      seen.add(c.ladder);
    }
  }

  /** The rungs a continuation contributes: the target's rungs from `at` onward, plus ITS continuation. */
  const tailOf = (c: ScaleLadderDef["continues"]): string[] => {
    if (!c) return [];
    const target = byName.get(c.ladder)!;
    const from = target.rungs.indexOf(c.at);
    return [...target.rungs.slice(from), ...tailOf(target.continues)];
  };

  const ladders: ResolvedLadder[] = defs.map((d) => {
    const chain = [...d.rungs, ...tailOf(d.continues)];
    return { name: d.name, own: d.rungs, chain, chainSet: new Set(chain) };
  });

  /** base(L) + ownIndex(rung) = rank(rung). Resolved target-first; a ladder that ends anywhere is 0. */
  const base = new Map<string, number>();
  const baseOf = (d: ScaleLadderDef, seen: Set<string>): number => {
    const cached = base.get(d.name);
    if (cached !== undefined) return cached;
    seen.add(d.name);
    const c = d.continues;
    let value = 0;
    if (c) {
      const target = byName.get(c.ladder)!;
      value = baseOf(target, seen) + target.rungs.indexOf(c.at) - d.rungs.length;
    }
    base.set(d.name, value);
    return value;
  };
  for (const d of defs) baseOf(d, new Set());
  const shift = -Math.min(...base.values());

  const ranks = new Map<string, number>();
  for (const d of defs) {
    const b = base.get(d.name)! + shift;
    d.rungs.forEach((r, i) => ranks.set(r, b + i));
  }
  return { ladders, ranks, home };
}

const RESOLVED = resolveLadders(LADDERS);

/** The name of the ladder a scale belongs to, or null for a tag on no known ladder. */
export function ladderNameOf(level: string): string | null {
  return RESOLVED.home.get(level)?.name ?? null;
}

/**
 * The OWN rungs of the ladder a scale belongs to, or null for an unknown tag.
 *
 * Own rungs, not the chain: this answers "which vocabulary is this rung's home", which stays a function
 * because own rungs are disjoint. {@link ladderChain} is the ordering comparability actually follows.
 */
export function ladderOf(level: string): readonly string[] | null {
  return RESOLVED.home.get(level)?.rungs ?? null;
}

/**
 * A ladder's full ordered CHAIN — its own rungs, then the tail of whatever it continues into. This is the
 * total order `coarser than` means on, and the unit {@link sameLadder} tests membership of.
 */
export function ladderChain(name: string): readonly string[] | null {
  return RESOLVED.ladders.find((l) => l.name === name)?.chain ?? null;
}

/**
 * The ladder chains that contain BOTH scales, by name. Empty when comparing them means nothing.
 *
 * Exported because "are these two comparable" and "along which ordering" are different questions, and any
 * caller ranking THREE OR MORE scales at once needs the second: comparability is not transitive across a
 * join (`organ`~`molecular` and `molecular`~`device`, but never `organ`~`device`), so testing each against
 * an arbitrary anchor can accept a set that lies on no single chain.
 */
export function commonChains(a: string, b: string): string[] {
  return RESOLVED.ladders.filter((l) => l.chainSet.has(a) && l.chainSet.has(b)).map((l) => l.name);
}

/** The one chain every one of these scales lies on, or null. The n-ary, join-safe form of {@link sameLadder}. */
export function commonChain(levels: readonly string[]): readonly string[] | null {
  if (levels.length === 0) return null;
  const hit = RESOLVED.ladders.find((l) => levels.every((x) => l.chainSet.has(x)));
  return hit?.chain ?? null;
}

/**
 * True when two scales lie on a COMMON CHAIN, i.e. when comparing them means anything.
 *
 * Ladder-name equality would refuse `device` vs `molecular`, which is a genuine refinement of the same
 * matter; chain membership admits exactly that and still refuses `organ` vs `firm`, because no chain holds
 * both. Note what it does NOT promise: transitivity. See {@link commonChain} for ranking three or more.
 */
export function sameLadder(a: string, b: string): boolean {
  for (const l of RESOLVED.ladders) if (l.chainSet.has(a) && l.chainSet.has(b)) return true;
  return false;
}

/**
 * Rank of a scale within its chain, coarsest = 0, larger = finer. -1 for an unknown tag.
 *
 * Deliberately NOT an index into the concatenated union of every ladder: that would make `nation` "finer
 * than" `quantum` by accident of declaration order, and every comparison built on it would be confidently
 * wrong. It is instead one global numbering that is CONSISTENT ALONG EVERY CHAIN — a joined ladder's rungs
 * are offset so its finest own rung sits one step coarser than the rung it continues at, which is what
 * makes `device` < `molecular` a plain comparison rather than a special case at every call site.
 *
 * The number is only meaningful between scales {@link sameLadder} admits. Two rungs on unrelated ladders
 * can share a rank; that was always true and the guard is why it never mattered.
 */
export function indexOfScale(level: ScaleLevel): number {
  return RESOLVED.ranks.get(level) ?? -1;
}

/**
 * HOW the thing is described at that scale. Orthogonal to {@link ScaleLevel}: an organ can be a b-rep
 * shell, a tet mesh, a label volume or a centerline tree, and all four are still "organ scale".
 */
export const REPR_KINDS = [
  "brep",
  "mesh",
  "medial",
  "volume",
  "particles",
  "field",
  "atoms",
  "state",
  "graph",
  "planar",
  "raster",
] as const;

export type ReprKind =
  /** Exact CAD surfaces — the op-tree's own output. Watertight, parametric, tiny. */
  | "brep"
  /** A triangle/tet mesh — imported anatomy, a tessellation, a simulation mesh. */
  | "mesh"
  /** A centerline graph with per-node radius — vessel trees, airways, nerves, tendon paths. The right
   *  representation for anything tubular: 1D flow solves on it directly, and it INFLATES to a surface
   *  on demand, so a dilating vessel is a radius change, not a remesh. */
  | "medial"
  /** A scalar/label voxel volume — CT/MR, a segmentation, a diffusion field. */
  | "volume"
  /** A particle/agent population — cells, blood cells, granular matter. */
  | "particles"
  /** A continuum field sampled over a region — pressure, temperature, concentration, potential. */
  | "field"
  /** Atoms + bonds. */
  | "atoms"
  /** No geometry: a named state vector integrated by an ODE. */
  | "state"
  /** A CONNECTIVITY graph — named terminals and the edges that join them, carrying NO geometry of its own.
   *  A netlist is exactly this: which pins sit on which net, and nothing about where anything is. What
   *  solves on it is every system whose unknowns live on the nodes and whose terms live on the edges —
   *  nodal analysis (the SPICE/MNA formulation), electrical-rules checking, reachability and ratsnest,
   *  any lumped network. Deliberately distinct from `medial`, which is a graph EMBEDDED in space with a
   *  radius per node and is therefore geometry: re-routing a net changes no `graph`, and dilating a vessel
   *  changes a `medial`. */
  | "graph"
  /** 2D geometry on a NAMED LAYER — polygons, paths and pads laid out in one plane, the layer naming which
   *  plane. A PCB copper or mask layer, an IC mask layer, a schematic sheet: all the same shape of thing.
   *  What solves on it is everything planar — clearance and design-rule checking, zone fill and routing,
   *  copper balance and area, sheet resistance and planar field extraction — and it is what a photoplot,
   *  a Gerber or a GDSII stream writes. It is also HALF of a solid: given a layer stack saying what sits
   *  between the planes and how thick each is, `planar` EXTRUDES to a `brep`/`mesh`, which is why a board's
   *  or a die's 3D form is DERIVED from the design rather than acquired alongside it. A drawing's vector
   *  artwork is the same shape of thing — bézier subpaths on a named layer — and needs no kind of its own. */
  | "planar"
  /** A REGULARLY SAMPLED LATTICE whose samples ARE the artifact rather than a measurement of one: an
   *  image's pixels, a decoded video frame, an audio buffer's PCM. (One dimension or two — the word is
   *  about the sampling, not about the dimension count; a mono buffer is a 1-D lattice and belongs here.)
   *  `cost` is in SAMPLES, which is why a ten-second clip and one still of it are four orders of magnitude
   *  apart and a {@link ResolutionParams.budget} can tell them apart without a second mechanism.
   *
   *  Deliberately distinct from the three kinds it sits nearest, because each of those describes something
   *  that exists independently of its grid and this one does not:
   *   • `volume` samples the MATERIAL a thing is made of — a CT scan is OF a body, and the body is there
   *     between the voxels. Nothing is behind a raster: the pixels are the picture.
   *   • `field` samples a PHYSICAL QUANTITY over a region of the modelled world, and the quantity is
   *     defined between the samples; the grid is a discretization choice a solver may refine. A raster's
   *     resolution is not a choice about how finely to measure — it is part of what the artifact IS.
   *   • `planar` is vector geometry: resolution-independent, and it EXTRUDES given a layer stack. A raster
   *     is what such geometry becomes once it has been sampled, and it extrudes to nothing. */
  | "raster";

// ── The typed particle graph: what an `atoms` or `particles` description is actually made of ─────────
//
// Three of the representation kinds above describe A POPULATION OF TYPED POINTS: `atoms` is that
// population with the bonds between them, `particles` is the same population with no links, and a
// coarse-grained bead model, a granular medium and a cell agent set are all the second one under
// different domain vocabulary. Until now the population itself was never on the wire — a representation
// pointed at a `feature` in this document or at an `asset` in a library, and a member built by a node
// that PARSED something (a SMILES string, a netlist, a point cloud) had neither, so its description was
// a name with nothing behind it.
//
// {@link ParticleGraph} is the third provenance: CONSTRUCTED. The population is carried by the
// representation that IS it, which is what makes a parsed structure legible in the graph rather than
// hidden in the TypeScript that built the graph.
//
// WHY THIS IS ONE TYPE AND NOT A NEW `ReprKind`. A twelfth kind would say the same thing `atoms` and
// `particles` already say, in a third word, and every `resolution` node in the system would then have
// two ways to ask for one description. The kinds answer HOW A MEMBER IS DESCRIBED; this answers WHAT IS
// IN that description. They are different questions, so they are different fields.
//
// WHY IT IS NOT A PORT TYPE EITHER. A wire carrying particles instead of a bundle would need its own
// `solver`, its own `resolution`, its own `output` — every consumer duplicated — to say the thing a
// bundle already says. A member travels; its descriptions travel with it.

/**
 * WHERE A PARTICLE IS AND WHAT IT IS DOING.
 *
 * `position` is mandatory and is the whole reason this type exists: a population whose members have no
 * place is a table, not a particle set, and every solver that reads one starts from where things are.
 * Everything else a particle carries is a named number, because a state variable that is not a number is
 * not something any of the integrators in this repository can advance.
 */
export interface ParticleState {
  /** Position in the population's own units (Ångström for a molecule, metres for granular media). */
  position: [number, number, number];
  /** Every other named number this particle carries — atomic number, mass, charge, radius, a velocity. */
  quantities?: Record<string, number>;
}

/** ONE particle: what it IS, and the state it is in. */
export interface Particle {
  /** Stable identity within the population. Links name particles by INDEX; this is what a reader names. */
  id: string;
  /**
   * WHAT IT IS, in the domain's own vocabulary — an OPLS-AA atom type, a coarse-grained bead type, a cell
   * type. A string rather than an enum because the vocabulary belongs to the domain, exactly as
   * {@link StageSolverKind} does; a closed union here would force every domain to lie about its species
   * in order to typecheck.
   */
  type: string;
  state: ParticleState;
}

/**
 * An undirected link between two particles. Indices into {@link ParticleGraph.particles}, `a < b`.
 *
 * A link is NOT geometry: it says two particles are joined, and the geometry is the two positions. That
 * is the same distinction `graph` and `medial` are kept apart by one level up.
 */
export interface ParticleLink {
  a: number;
  b: number;
  /** What kind of link, in the domain's vocabulary (a bond order tag, a spring, a contact). */
  type?: string;
  /** The link's one number — a bond order, a stiffness, an edge weight. */
  weight?: number;
}

/**
 * A POPULATION OF TYPED PARTICLES AND THE LINKS AMONG THEM — the content of a description that was
 * constructed rather than looked up.
 */
export interface ParticleGraph {
  particles: Particle[];
  /**
   * The links. EMPTY is a real answer and not a missing one — a granular medium, a cell population and a
   * point cloud are all genuinely unlinked — so it is required rather than optional: absent would be
   * indistinguishable from a reader that forgot them.
   *
   * The SAME graph serves both kinds that carry one. What differs between `atoms` and `particles` is what
   * READS it: the force field integrates the links, and the nuclei-as-scattering-centres description does
   * not look at them. Handing the second a stripped copy would be two populations to keep in step for the
   * sake of a distinction the `kind` already makes.
   */
  links: ParticleLink[];
}

/**
 * The hard ceiling on how many particles ONE representation may carry inline.
 *
 * The same argument as {@link MAX_PRODUCED_MEMBERS}, one level down: a constructed population is the only
 * thing on a wire whose size is not bounded by the document, so a three-line notation must not be able to
 * put a million points on it. Anything larger is not a constructed population — it is a dataset, and a
 * dataset belongs behind a `feature` or an `asset`, where nothing has to carry it through an evaluation.
 * Refused, never truncated.
 */
export const MAX_PARTICLES = 10_000;

/**
 * WHERE A DERIVED DESCRIPTION CAME FROM — the fourth provenance.
 *
 * `feature`, `asset` and `particles` all answer "who already has these bytes". This one answers a
 * different question: **nobody does, and here is the description they are computed FROM.** A `brep`
 * tessellated into a `mesh`, a `planar` layer stack extruded into a `brep`, a `medial` centerline
 * inflated into a surface — three instances of one operation, and the `ReprKind` comments have asserted
 * all three exist since the kinds were written while nothing implemented any of them.
 *
 * It is a field on {@link Representation} rather than a twelfth {@link ReprKind} for exactly the reason
 * {@link ParticleGraph} is: the kinds answer HOW A MEMBER IS DESCRIBED, and a tessellated brep is
 * described as a `mesh` — the same way any other mesh is. What differs is where it came from, and
 * provenance is a different question from description.
 *
 * The substrate NEVER performs the derivation: this file is pure (no kernel, no DOM) and must stay so.
 * `via` names a transform registered on the resolver seam, which is supplied by whichever tier can
 * actually compute it — the browser, or a headless service. That is the same property that lets an
 * `asset` key resolve identically in both.
 */
export interface DerivedFrom {
  /** The description this one is computed FROM. Carried whole, so a consumer can cite the source rung. */
  from: Representation;
  /**
   * The transform's registered name — `"tessellate"`, `"extrude"`, `"inflate"`. A bare string for the
   * same reason {@link StageSolverKind} is: the vocabulary belongs to the domains, and a closed union
   * here would force a domain to lie about its derivation in order to typecheck.
   */
  via: string;
  /** Transform parameters — a tessellation deflection, a layer stack, a sampling rate. */
  params?: Record<string, unknown>;
}

/**
 * ONE description of a member. Its content comes from exactly one of four places: `feature` (already in
 * this document), `asset` (a library key fetched only if a `resolution` node actually routes to this
 * level), `particles` (CONSTRUCTED by the node that made this member), or `derived` (COMPUTED from
 * another description by a `materialize` node — see {@link DerivedFrom}). Deferred is the default for
 * anything below organ scale: a whole-body cellular representation must never be materialized because a
 * document happens to mention it.
 */
export interface Representation {
  level: ScaleLevel;
  kind: ReprKind;
  /**
   * An id in the ENCLOSING DOCUMENT carrying the geometry/data — what {@link StageCtx.features} resolves.
   *
   * A bare `string` because the substrate never mints one and never dereferences one: it is the domain's
   * own handle (a 3D feature id, a schematic symbol id), carried verbatim from the `group` node that
   * declared it to the {@link OutputTap} that reports it.
   */
  feature?: string;
  /** A library/asset key resolved lazily when this level is routed to. */
  asset?: string;
  /**
   * The population this description IS, when a node constructed it. Only the two kinds that ARE a
   * population of typed points may carry one — `atoms` and `particles`. A `mesh` generated FROM particles
   * or a `volume` sampled AT them is a different quantity, and hanging the points off it would claim the
   * mesh is the particles; that is a named error, not a convention.
   */
  particles?: ParticleGraph;
  /**
   * Set when a `materialize` node COMPUTED this description from another one. See {@link DerivedFrom}.
   *
   * A representation carrying this has no bytes yet and no place to fetch them from — the resolver seam
   * runs `derived.via` over `derived.from` to produce them. That is deliberately the same lazy contract
   * an `asset` key has: declaring a derivation costs nothing until something routes to it.
   */
  derived?: DerivedFrom;
  /** Cost hint in the natural unit of `kind` (triangles, voxels, cells, atoms). Drives `"budget"`. */
  cost?: number;
  /** Provenance — the dataset this came from, carried so exports can cite it. */
  source?: string;
  /** Free-form per-representation extras (a label id, a segmentation index, a units tag…). */
  params?: Record<string, unknown>;
}

/** A physical THING that travels through the graph, with every description of itself attached. */
export interface BundleMember {
  /** Stable identity of the thing, NOT of any one representation (e.g. `"organ:heart"`, `"vessel:aorta"`). */
  id: string;
  name?: string;
  /** Semantic visibility group / anatomical system — what a user toggles in the layers panel. */
  layer?: string;
  /** Every representation of this member, in any order. */
  representations: Representation[];
}

// ── Bundles: the value that flows along a wire ───────────────────────────────────────────────────────

/**
 * WHERE A MEMBER CAME FROM, for the members that were not simply declared.
 *
 * Only `expand` and `aggregate` set this, and it exists for one reason: an aggregate has a DIFFERENT ID
 * from its parts and a part has a different id from its parent, so identity alone can no longer answer
 * "are these two the same thing at two scales?". Recording the derivation is what lets `couple` say
 * "these are LINKED" without ever saying "these are the SAME" — the two claims have different
 * consequences and pretending the second when you mean the first silently couples unrelated things.
 */
export interface MemberLineage {
  /** The `expand` / `aggregate` node that derived this member. */
  node: string;
  /** The member this one was EXPANDED FROM. Direct parent only — lineage is not transitively closed. */
  parent?: string;
  /** The members this one AGGREGATES, sorted, so the record is reproducible across evaluations. */
  parts?: string[];
}

/** A member as it exists at some point in the graph: one ACTIVE representation + the solvers applied so far. */
export interface ResolvedMember {
  id: string;
  name?: string;
  layer?: string;
  /** The representation a `resolution` node selected (or the first declared one before any routing). */
  active: Representation;
  /** All representations, still carried — a later `resolution` node can re-route. */
  representations: Representation[];
  /** Solver families applied to this member, in the order the graph applies them. */
  governedBy: { solver: StageSolverKind; stage: string }[];
  /**
   * Named scalars computed FOR this member by upstream `code` nodes, carried along the wire.
   *
   * This is what makes a code node a first-class citizen rather than a calculator off to the side: a
   * subsystem's equations write their result onto the very members a downstream solver stage governs, so
   * the runtime receives them in {@link SolverStage.members} without any new channel. Absent (rather than
   * zero-filled) when nothing computed anything — an unpublished quantity must never read as 0.
   */
  quantities?: Record<string, number>;
  /**
   * How this member was DERIVED, when it was. Absent for anything declared or lifted from a feature.
   *
   * Deliberately not inherited through a chain of expansions: a part records its immediate parent and an
   * aggregate records its immediate parts, and that is all. A transitive closure would let `couple` link
   * a household to a trade bloc through four intermediate rungs — a correspondence nobody stated.
   */
  lineage?: MemberLineage;
}

/** The value on a `bundle` wire. */
export interface Bundle {
  members: ResolvedMember[];
}

export const BUNDLE: PortType = "bundle";
/** A named value published by a `code` node and read by name in a downstream expression. */
export const SIGNAL: PortType = "signal";
/** A `router` or `choose` node's decision. Consumed by {@link routeGraph}, not by another node's `evaluate`. */
export const GATE: PortType = "gate";
/**
 * A `container` node's COMPILED INNER PLAN. Consumed by {@link stagePlan} when it splices a container's
 * stages into the document's, exactly as {@link GATE} is consumed by {@link routeGraph} — a port whose
 * reader is the compiler rather than another node, so the inner half of the graph reaches the runtime
 * without a second, sidecar traversal that could disagree with the evaluation.
 */
export const PLAN: PortType = "plan";

/** The value on a `signal` wire: one named datum, readable as `signals.<name>` in an expression. */
export interface StageSignal {
  name: string;
  value: ExprData;
}

/**
 * THE VALUE ON A `source` WIRE — an emitter / boundary condition, described in the DOMAIN's own terms.
 *
 * The substrate declares exactly the two fields it reads and nothing else, because it genuinely reads
 * nothing else: a `source` node's `evaluate` publishes its authored params verbatim, and {@link stagePlan}
 * carries them onto {@link SolverStage.sources} without looking inside. WHAT an emitter is made of — a
 * world position in millimetres and a flow rate for 3D's `DynamicsSource`, something else entirely for a
 * domain whose "source" is a boundary temperature or a demand shock — is the solver's knowledge, and a
 * substrate that spelled one domain's shape out here would be describing that domain rather than the
 * structure.
 *
 * `id` is the handle a runtime keys the emitter by; `kind` names the family it feeds, an open string for
 * the same reason {@link StageSolverKind} is. Everything else rides along and is read at the one place
 * that knows what it means.
 */
export interface StageSource {
  id: string;
  kind: string;
}

// ── Node params, one interface per node type ─────────────────────────────────────────────────────────

/**
 * LOOK ONE AUTHORED ID UP IN THE ENCLOSING DOCUMENT and describe what is there.
 *
 * The `group` node's half of the same seam a `structure` node has in {@link StructureReader}: the
 * substrate says WHAT it needs — an id in, a member with its representations out — and the domain that
 * owns the document supplies it through {@link StageCtx.features}. 3D hands in a reader over its feature
 * map; a domain whose objects are countries or netlist symbols hands in its own; a domain that declares
 * its members outright hands in nothing.
 *
 * Pure and synchronous, exactly like every `evaluate` in this registry and exactly like a
 * {@link StructureReader}: a reader that had to fetch is not a reader, it is a service, and its result
 * belongs on a wire rather than inside a compile.
 *
 * `null` means NOT PRESENT — the id names nothing in this document. The `group` node skips it, which is
 * the same thing it has always done for an id the document no longer contains; a reader that wants a
 * missing id to be loud throws instead, and the error lands on the node.
 */
export type FeatureReader = (id: string) => BundleMember | null;

export interface GroupParams {
  /**
   * Ids to LOOK UP in the enclosing document, lifted to members by {@link StageCtx.features}.
   *
   * The lookup is the domain's, not the substrate's: what a "feature" is made of and which
   * {@link ReprKind} it lifts to are facts about a 3D document, a schematic or an atlas, and a stage
   * graph that knew any of them would only work for the one domain it knew. Declaring ids here and
   * being handed the reader is the same shape as a `structure` node's notation and {@link
   * StageCtx.readers} — the substrate says WHAT it needs and the domain supplies it.
   */
  features?: string[];
  /** Explicitly declared multi-representation members (the atlas case). */
  members?: BundleMember[];
}

/**
 * The hard ceiling on how many members ONE producing node may put on a wire.
 *
 * A producer is the only node type whose output is not bounded by its input, so it is the only one that
 * can turn a three-line program into a scene nothing downstream can survive. The cap is refused, never
 * truncated: a producer that quietly stops at ten thousand of the twelve thousand objects it meant to
 * make has produced a scene that is wrong in a way no error names. A node may lower it with `limit`; it
 * may not raise it, exactly as a `code` node cannot raise its own fuel.
 */
export const MAX_PRODUCED_MEMBERS = 10_000;

/**
 * The characters a produced object KEY may use — the part of a member id an authored program chooses.
 *
 * Restrictive on purpose. A member id is referenced by other nodes' `members` lists, by exports, and by
 * whatever the runtime keys its solver instances by, so a key containing a space, a quote or a newline is
 * a reference nobody can write back. Refusing at the point of production is the only place the mistake is
 * still one member instead of a scene full of unaddressable objects.
 */
const PRODUCED_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/;

/** Params shared by every node that AUTHORS members rather than forwarding them. */
interface ProducingParams {
  /** Must be {@link EXPR_LANGUAGE}. Anything else is a named error, never a downgrade. */
  language?: string;
  /** The program. See each node type for the shape it must produce. */
  code: string;
  /** Literal settings the program reads as `params.<name>` — the node's own dials. */
  constants?: Record<string, number | string | boolean>;
  /**
   * Lower the per-node member ceiling below {@link MAX_PRODUCED_MEMBERS}. A definition cluster that
   * knows it describes twenty-six vertebrae should say twenty-six, so a parameter typo fails on this node
   * with a number in the message rather than somewhere downstream with a stack trace.
   */
  limit?: number;
}

/**
 * `produce` — the node whose output bundle it CONSTRUCTS.
 *
 * The program returns a LIST of object definitions:
 *
 * ```
 * [{ key: "rib_left_1", name: "Rib 1 (left)", layer: "system:skeletal",
 *    representations: [{ level: "organ", kind: "mesh", asset: "…", cost: 20000, source: "…" }] }]
 * ```
 *
 * and each becomes a member with id `"<prefix>:<key>"`.
 */
export interface ProduceParams extends ProducingParams {
  /**
   * The namespace produced ids sit in. Defaults to the NODE ID.
   *
   * Ids have to be reproducible across evaluations or every reference to them — a stage's `members` list,
   * a coupling, a saved selection — breaks the moment the document is reopened. They are reproducible
   * here because both halves are: the program is deterministic (see `./expr.ts`) so the same parameters
   * yield the same keys in the same order, and the prefix is a stable authored string. Setting `prefix`
   * explicitly is what decouples the id from the node id, so RENAMING the node does not silently rename
   * every object it makes.
   */
  prefix?: string;
  /** Layer for produced members that do not name their own. */
  layer?: string;
}

/**
 * `expand` — one member becomes many. A POPULATION CHANGE, not a re-description.
 *
 * The program runs once per selected member (reading it as `member`, exactly as a member-scope `code`
 * node does) and returns the same list-of-definitions shape `produce` uses. Each part's id is
 * `"<parent id>/<key>"`, so provenance is legible in the id itself and two parents can use the same part
 * key without colliding.
 *
 * The parent is REPLACED by its parts — that is what "the population changed" means. Parts start
 * UNGOVERNED and carry no quantities: a stage that governed the nation did not govern its firms, and the
 * nation's GDP is not each firm's revenue. Whatever should carry across is stated by a `code` node or by
 * a `couple`, in the open.
 */
export interface ExpandParams extends ProducingParams {
  /** Restrict to members in these layers; the rest pass through unexpanded. */
  layers?: string[];
  /** Restrict to these member ids. Absent = every member on the wire; present-but-empty expands nothing. */
  members?: string[];
}

/**
 * `aggregate` — many members become one. The same population change, read backwards.
 *
 * The program runs once per selected member and returns the KEY of the aggregate that member belongs to
 * — either a bare string, or `{ key, name?, layer? }` — or `null` for "leave this one alone", which is
 * how a node aggregates part of a bundle without touching the rest.
 */
export interface AggregateParams extends ProducingParams {
  /**
   * The rung the aggregate sits at, and the level of the single representation it carries.
   *
   * Checked against the parts: an aggregate must be on the SAME LADDER as the things it aggregates and
   * no FINER than any of them. Both failures are named errors. Aggregating organs into a `firm` is not a
   * coarser view of anything — it is arithmetic across two vocabularies — and an "aggregate" that lands
   * finer than its parts is a word being used for something else entirely.
   */
  level: ScaleLevel;
  /** How the aggregate is described. Defaults to `"state"` — an aggregate usually has no geometry. */
  kind?: ReprKind;
  /** Namespace for aggregate ids (`"<prefix>:<key>"`). Defaults to the node id, as {@link ProduceParams.prefix}. */
  prefix?: string;
  /**
   * Quantity names to SUM from the parts onto the aggregate. Nothing is summed unless it is named here.
   *
   * There is no default because there is no default that is right. Summing revenue over firms is a
   * national account; summing pressure over vessels is nonsense; averaging either is a third thing. An
   * explicit list makes the one legitimate case cheap and leaves everything else to a `code` node, which
   * is where a real aggregation rule belongs.
   */
  sum?: string[];
  layers?: string[];
  members?: string[];
}

export interface ResolutionParams {
  /** The scale to route each member to. */
  level: ScaleLevel;
  /**
   * `"exact"` — a member with no representation AT this level is an ERROR naming that member. Use when
   * the downstream solver is only meaningful at one scale.
   * `"at-most"` — select the finest representation no finer than `level`. A DECLARED selection policy,
   * not a silent fallback: what it picked is reported per member on the node's output.
   */
  policy?: "exact" | "at-most";
  /** Optional `kind` filter — route to a `medial` organ representation rather than its `mesh`, say. */
  kind?: ReprKind;
  /**
   * Cost ceiling in the representation's own unit. With a budget set, members are routed finest-first
   * until the budget is spent, then the rest route one level coarser. Absent = no ceiling.
   */
  budget?: number;
  /** Restrict this node to members in these layers; others pass through untouched. */
  layers?: string[];
  /** Restrict to these member ids. Absent/empty = every member on the wire. */
  members?: string[];
}

/**
 * MATERIALIZE — turn the description a member HAS into the description a consumer NEEDS.
 *
 * The one node that changes a member's {@link ReprKind}. Every other bundle node either selects among
 * descriptions a member already declares (`resolution`), changes the member POPULATION (`expand`,
 * `aggregate`), or authors members from nothing (`group`, `produce`, `structure`). None of them can
 * answer "this member is an exact b-rep and the viewport eats triangles", which is the single most
 * expensive operation in a CAD document and had no representation in the routing at all.
 *
 * It does NOT compute anything here — this module is pure. It ATTACHES a {@link DerivedFrom} to each
 * member, declaring what should be computed and from what; the resolver seam materializes it when
 * something actually routes to it. So a materialize node in a graph nobody renders costs nothing, which
 * is the same lazy contract `asset` representations have.
 */
export interface MaterializeParams {
  /** The {@link ReprKind} to materialize INTO. */
  kind: ReprKind;
  /**
   * The transform's registered name. Defaults to the canonical one for `kind` when omitted
   * ({@link defaultTransformFor}) — `mesh` → `"tessellate"`, `brep` → `"extrude"`.
   *
   * Named separately from `kind` because a target kind does not determine the route to it: a `mesh` can
   * come from tessellating a `brep`, inflating a `medial`, or marching a `volume`, and those are three
   * different transforms producing the same kind. Recording which one ran is what makes a rebuilt mesh
   * explicable rather than merely present.
   */
  via?: string;
  /**
   * The scale to materialize AT. Absent = each member materializes at the level it is already routed
   * to, which is what a `resolution` node upstream is for. Set it only when this node should also
   * re-rung; two nodes that both re-rung are two places to look when the answer is wrong.
   */
  level?: ScaleLevel;
  /**
   * Cost ceiling in the target kind's own unit (triangles for `mesh`, voxels for `volume`). Carried onto
   * the derived representation's `cost` so the SAME budget machinery `resolution` uses applies here, and
   * so a consumer can refuse a materialization before paying for it. Absent = no ceiling.
   */
  budget?: number;
  /** Transform parameters, passed to the registered transform verbatim (a deflection, a layer stack). */
  options?: Record<string, unknown>;
  /**
   * What to do with a member that is ALREADY described in `kind`.
   *
   * `"reuse"` (default) — route to the existing description; deriving a mesh from a mesh is work that
   * produces nothing. `"force"` — derive anyway, which is what re-tessellating at a finer deflection
   * means. The distinction is real and silently choosing either one is a lie about what ran.
   */
  existing?: "reuse" | "force";
  /**
   * A member this node cannot materialize — no source description, no registered transform — is an ERROR
   * naming that member. There is deliberately no "skip" policy: a viewport that silently drops the one
   * body it could not tessellate renders an incomplete scene that looks complete, which is precisely the
   * failure the resolver seam's LOUD FAILURE rule exists to prevent.
   *
   * Restrict this node's reach with `layers`/`members` instead — a member this node was never asked to
   * materialize passes through untouched and is not an error.
   */
  layers?: string[];
  /** Restrict to these member ids. Absent/empty = every member on the wire. */
  members?: string[];
}

/**
 * The canonical transform for a target kind — the one a `materialize` node uses when `via` is absent.
 *
 * Only the derivations the {@link ReprKind} comments already assert are listed. A kind with no canonical
 * route is not given a made-up one: `materialize` reports it as unmaterializable rather than inventing a
 * transform name that nothing can be registered against.
 */
export function defaultTransformFor(kind: ReprKind): string | null {
  switch (kind) {
    // "A triangle/tet mesh" — from exact surfaces (`brep`), from a centerline that INFLATES (`medial`),
    // or from a sampled lattice. `tessellate` is the name of the whole family; the transform picks the
    // route from the SOURCE kind it is handed, which is the fact it alone knows.
    case "mesh":
      return "tessellate";
    // "given a layer stack … `planar` EXTRUDES to a `brep`/`mesh`" — graph.ts's own words on `planar`.
    case "brep":
      return "extrude";
    // "A scalar/label voxel volume" — sampling a surface or a field onto a lattice.
    case "volume":
      return "sample";
    // "what such geometry becomes once it has been sampled" — the `raster` comment's own description.
    case "raster":
      return "rasterize";
    default:
      return null;
  }
}

/**
 * The dynamics family a stage runs, IN THE DOMAIN'S OWN VOCABULARY.
 *
 * An open string, for the same reason {@link Particle.type} is one. 3D's twelve physics families
 * (`rigid`, `soft`, `fluid`, `molecular`, …) are the ones with a registered factory today; a geo trial's
 * stages are `impact`/`flow`/`game`, and an EDA sheet's are its own. A closed union would either name one
 * domain's families in the substrate — which is the thing this module exists not to do — or force every
 * other domain to lie about what it runs in order to typecheck.
 *
 * Naming a family with no registered factory is not a silent no-op: the runtime reports it as
 * declared-not-executing, which is the honest state and the one the studio Graph pane renders.
 */
export type StageSolverKind = string;

export interface SolverParams {
  /** The dynamics family this stage runs, in the domain's own vocabulary. See {@link StageSolverKind}. */
  solver: StageSolverKind;
  /**
   * WHICH VERB THIS STAGE ASKS FOR — `advance`, `solve`, `event` or `sweep`.
   *
   * Absent means "whichever verb this kernel's lane runs", which for almost every stage is the right
   * answer and is what the runtime already derives: a kernel that evolves in time is on the clock, one
   * that does not is solved.
   *
   * It exists because one netlist genuinely needs three. `app-eda` runs a DC operating point (a solve,
   * Newton with gmin and source continuation), a transient (an advance with its own LTE-controlled
   * step), and an AC analysis (a sweep over that solve) — over the SAME circuit, chosen by an authored
   * string, and its engine registers no factory partly because the plan had no way to ask for one of
   * the three. `Registration.protocols` is a CAPABILITY set: it says what a kernel can do, not what
   * this stage wants done. Those are different questions and only the document can answer the second.
   *
   * A stage asking for a verb its kernel does not declare is a run that cannot happen, and the runtime
   * reports it as such rather than silently picking another.
   */
  protocol?: StageProtocol;
  /**
   * WHICH METHOD THIS STAGE ASKS FOR — the ALGORITHM, not the family and not the verb.
   *
   * Exactly symmetric to {@link protocol}, one field over: `Registration.method` in the solver registry
   * is a CAPABILITY — what the kernel that answers here actually computes — and this is the REQUEST.
   * Only the document can say the second, and a stage asking for a method its kernel does not declare
   * is refused rather than answered by a different algorithm.
   *
   * ABSENT MEANS "whichever method this family's lane runs", which is right for almost every stage and
   * must not become an error. The ask exists for the case the inversion is about: *3D solving is the
   * baseline and a 2D closed form is an optimisation that must earn its use.* A ladder with no declared
   * default resolves in practice to whichever rung was implemented first — which is how a planar
   * closed form came to be applied to every geometry with its own validity window computed, recorded,
   * and read by nothing.
   *
   * ── Why this is a DOCUMENT fact and not a panel's state ─────────────────────────────────────────
   *
   * The same choice has to render three different ways — a "simulation mode: {flat, 3D}" select in one
   * surface, two differently-labelled buttons in another, nothing at all in a third — so it cannot live
   * in any one panel. And a widget local to an editor cannot be read by the agent tools, by a headless
   * eval, or by a recording asking which algorithm produced a frame. A number's derivation is part of
   * what the number IS.
   *
   * OPEN STRING, for the reason {@link StageSolverKind} is one: a closed union would name one domain's
   * algorithms in the substrate. The names are the kernels' own — "Hammerstad-Jensen microstrip", not
   * "closed-form". See `Registration.method` on why generic naming is the defect this ends.
   */
  method?: string;
  /** Solver-specific settings, passed through to the runtime verbatim. */
  params?: Record<string, unknown>;
  /** Restrict to members in these layers (others pass through ungoverned). */
  layers?: string[];
  /**
   * Restrict to these member ids. ABSENT = every member on the wire — which is what makes the chain read
   * the way it looks: run the whole bundle through the collision block and everything in it collides.
   * Present-but-EMPTY governs nothing, which is the honest description of a stage that only transports
   * what its `sources` emit (a fluid filling a basin integrates no body in the bundle).
   */
  members?: string[];
  /**
   * Substeps per world step for this stage — SUGAR for a one-stage temporal container, not a second
   * mechanism.
   *
   * "Run this n times per world step" is a fold with the graph erased: no clock the stage can read, no
   * termination test, no way to cover two stages, and nothing in the dock to see. The general form is a
   * `container` with `maxSteps: n` around the stage, and the two do not compete — a stage's COMPILED rate
   * is the PRODUCT of this number and the iteration count of every temporal container enclosing it (see
   * {@link scalePlanRate}), so writing both composes rather than one silently winning.
   *
   * Kept because the degenerate case is genuinely one number and wrapping a single stage in a box to say
   * it would be ceremony. Reach for the container the moment the loop needs to be seen, needs the clock,
   * or covers more than one stage.
   */
  substeps?: number;
  /**
   * Run this stage once every `period` world steps, advancing it by `period × dt` when it does.
   *
   * The other half of multi-rate, and until now the missing one: {@link substeps} makes a stage FINER
   * than the world and there was no way to make one COARSER. Every stage ran every step, so a plan that
   * put a membrane at microseconds beside a lumped physiology at fifty milliseconds had to step the
   * physiology at the membrane's rate — thousands of integrations of a compartment model per second of
   * simulated time, to produce a number that changes on the scale of a heartbeat.
   *
   * That is not only waste. A kernel asked to integrate far below its own timescale accumulates
   * round-off in place of signal, and a lumped model has no stability criterion that says so — it just
   * quietly returns a worse answer than it would have at its natural step.
   *
   * The two compose into a rational rate: `substeps: 4, period: 3` is four inner steps every three world
   * steps, each of length `3·dt/4`. A stage that says neither runs once per world step, as before.
   *
   * WHAT A COARSE STAGE COSTS: its published couplings are staler — a fine stage reading from it may see
   * a value up to `period` world steps old.
   */
  period?: number;
}

export interface CoupleParams {
  /** The exchanged quantity, e.g. `"pressure"`, `"strain"`, `"concentration"`, `"temperature"`. */
  quantity: string;
  /**
   * HOW TWO SIMULTANEOUS DELIVERIES OF THIS QUANTITY COMBINE. Required, with no default.
   *
   *   `transfer`   a conserved extensive quantity moving between subsystems — power, force, current,
   *                mass flow. Two contributors ADD. Two muscles pulling one tendon at 40 N and 60 N
   *                give 100 N, not 50 N with higher confidence.
   *   `estimate`   several independent estimates of ONE uncertain intensive property — a pressure, a
   *                temperature, a loss fraction. Precision-weighted fusion. The contributors are
   *                rivals: an aorta has one pressure and two models disagree about it.
   *   `residual`   the two ends must AGREE; a delivery is an ITERATE of a fixed point, not a value
   *                handed over. The runtime keeps the discrepancy and reports non-convergence.
   *   `prescribe`  exactly ONE publisher per step — a boundary condition, a control command, a
   *                prescribed geometry. A second is a CONFLICT and is reported, because there is no
   *                arithmetic that makes two prescriptions into one.
   *   `compose`    two independent FRACTIONAL effects: `1 - (1-a)(1-b)`, because what survives
   *                multiplies. Two embargoes of 0.6 leave 0.16 flowing. Two optical filters, two
   *                failure probabilities, two attenuations.
   *
   * ── Why this has no default ──────────────────────────────────────────────────────────────────────
   *
   * It had one, and the default was `estimate` for every quantity in the system. `CouplingBus.deliver`
   * precision-weighted-fused two deliveries unconditionally, with no branch on the quantity name — so
   * an additive quantity averaged, a fixed-point iterate averaged with its own previous iterate, and
   * two control commands became a control command that neither publisher asked for.
   *
   * This document format already reached the same conclusion one layer up, for the same reason:
   * {@link AggregateParams.sum} says "Nothing is summed unless it is named here. There is no default
   * because there is no default that is right", enforced and pinned by a test named *"an unnamed
   * quantity must not be summed — averaging and adding are different, and both are wrong by default"*.
   * That is a statement about a SUMMARY. This is the same statement about the channel that carries the
   * physics, where being wrong by default costs more.
   */
  combine: CombineLaw;
  /**
   * THE UNIT THE LINK CARRIES. Required, and `"1"` is the answer for a dimensionless index.
   *
   * The coupling bus is documented as the ONLY channel between two stages, and until this field
   * existed it carried a free-string `quantity` and a scalar `gain` and nothing else. Three
   * consequences, all live:
   *
   *   • A lumped cardiac stage publishes `"pressure"` in **mmHg** (the physiological convention, and
   *     what `app-human-body` reads) while a vessel stage publishes `"pressure"` in **Pa**. They differ
   *     by 133.322, and the bus combines them under the declared law as though they were two readings
   *     of one number.
   *   • `"flow"` in m³/s against mL/min is a factor of 1.667e-8; `"force"` in N against kg·mm/s² is
   *     1000.
   *   • **`gain` could already express a unit conversion, and that is the problem.** A `gain: 133.322`
   *     in a plan is indistinguishable from a real modelling coefficient, so the one number a reader
   *     might have used to notice is the number that hides it. A gain is a physical coefficient now;
   *     a unit mismatch is a refusal.
   *
   * The bus already invested in three honesty axes — `age()` for staleness, `precisionOf()` for
   * confidence, `provenanceOf()` for where the confidence came from — each with a paragraph explaining
   * why "you could not previously ask this question". Unit was the fourth and it was missing.
   */
  unit: string;
  direction?: "coarse-to-fine" | "fine-to-coarse" | "two-way";
  /**
   * Scalar gain applied to the exchanged quantity — a PHYSICAL coefficient or a relaxation factor.
   *
   * NOT a unit conversion. It could be used as one and that was exactly the hazard: a conversion
   * factor and a coupling coefficient are the same number here, so nothing could tell them apart.
   * Units are declared and checked now, so a `gain` that is really a conversion is a bug with a name.
   */
  gain?: number;
}

/**
 * How two simultaneous deliveries of one coupled quantity combine. See {@link CoupleParams.combine}.
 *
 * Declared HERE rather than imported from the runtime, because the document format may not depend on an
 * engine — a 3D document that names a coupling law has to be readable by anything that reads the format, and
 * `@commandagi/document` sits below `@commandagi/sim-core` by design. The runtime's `exec/transfer.ts`
 * holds the arithmetic and the argument for each law; this is the vocabulary a document may state.
 */
export type CombineLaw = "transfer" | "estimate" | "residual" | "prescribe" | "compose";

/**
 * The verbs a stage may ask for. See {@link SolverParams.protocol}.
 *
 * Declared here rather than imported from the runtime, for the same reason `CombineLaw` is: a document
 * that names a verb must be readable by anything that reads the format, and `@commandagi/document` sits
 * below `@commandagi/sim-core` by design. The engine's `ProtocolKind` is the same four words with the
 * dispatch behind them.
 */
export type StageProtocol = "advance" | "solve" | "event" | "sweep";

export interface OutputParams {
  /** `viewport` — rendered live. `export` — written by an exporter. `reference` — consumed by other files. */
  role?: "viewport" | "export" | "reference";
}

/**
 * The ONE language a `code` or `router` node may be written in.
 *
 * A single accepted value is the enforcement, not a convention. `./expr.ts` is capability-free by
 * construction — no host bridge, no prototype path, a data-only environment, hard fuel and depth caps — so
 * evaluating it from a document a stranger sent needs no trust decision at all, and the stage graph
 * therefore carries none. Every other runtime a reader might expect ("javascript", "python", the `/repl`
 * service) is REFUSED BY NAME below rather than approximated: those need a real sandbox and an async,
 * side-effecting call, and a graph `evaluate` is pure and synchronous. Refusing loudly keeps the boundary
 * where it is auditable — in the type, in the error text, and in a test — instead of in a comment.
 */
export const EXPR_LANGUAGE = "cagi-expr";

export interface CodeParams {
  /** Must be {@link EXPR_LANGUAGE}. Anything else is a named error, never a downgrade. */
  language?: string;
  /** The program: `let` bindings, then one expression. See `./expr.ts` for the grammar. */
  code: string;
  /**
   * `"graph"` — run ONCE over the whole bundle; the result is published on `value`.
   * `"member"` — run once per SELECTED member; the result must be a record of numbers and is merged into
   * that member's {@link ResolvedMember.quantities}. One fuel budget is shared across every member, so a
   * node's total cost is bounded by the node, not by the size of the scene.
   */
  scope?: "graph" | "member";
  /** Literal settings the program reads as `params.<name>` — the node's own dials. */
  constants?: Record<string, number | string | boolean>;
  /** The name this node publishes under (`signals.<name>` downstream). Defaults to the node id. */
  name?: string;
  /** Restrict `"member"` scope to members in these layers. */
  layers?: string[];
  /** Restrict `"member"` scope to these member ids. Present-but-empty computes nothing. */
  members?: string[];
}

// ── `structure`: objects READ OUT OF A NOTATION, and the one thing `code` can never be ──────────────
//
// A `produce` node constructs its bundle from a program in {@link EXPR_LANGUAGE}, and that is the right
// shape for a definition that is arithmetic over parameters — twenty-six vertebrae, twenty-six lattice
// translations. It is the WRONG shape, and cannot be made the right one, for a definition written in a
// NOTATION: a SMILES string, a netlist, a G-code program, a structure file. Reading one is a graph
// algorithm — a tokenizer, a ring-closure table, a connected-component pass — and `./expr.ts` has no
// loop, no fold and no terminating recursion BY CONSTRUCTION, because that is exactly what makes it safe
// to evaluate a document a stranger sent. Widening the interpreter until a parser fits would trade the
// one property the whole trust model rests on for a convenience.
//
// So the parse is a node type whose `evaluate` calls a real reader, and the readers are HANDED TO THE
// EVALUATION ({@link StageCtx.readers}) rather than compiled in here. Two consequences, both wanted:
// this file stays domain-agnostic (there is no chemistry in the substrate, exactly as there is no
// electronics), and a document naming a notation nobody supplied is a NAMED ERROR on the node rather
// than a bundle that quietly comes back empty.

/**
 * What a reader read: the objects the notation declares, and the derivation it wants downstream nodes to
 * be able to see.
 *
 * `members` carry their OWN ids, like a `group`'s declared members and unlike a `produce` node's — a
 * reader is code, not authored data, so it can take responsibility for naming what it found, and a
 * notation's objects usually already have names the rest of the document refers to them by.
 */
export interface StructureReading {
  members: BundleMember[];
  /**
   * The derivation, published on the node's `value` port as an ordinary signal.
   *
   * This is the half that makes a parse composable: the reader knows things about the structure that no
   * expression could recompute (which atoms form a ring, which bonds are bridges), and publishing them
   * as data is how the `expand` and `router` nodes downstream stay ordinary authored expressions.
   */
  signal: ExprData;
}

/**
 * Read a text in some notation into objects. Pure and synchronous, exactly like every `evaluate` in this
 * registry: a reader that needed to fetch or shell out is not a reader, it is a service, and its result
 * belongs on a wire rather than inside a compile.
 */
export type StructureReader = (
  text: string,
  params: Readonly<Record<string, number | string | boolean>>,
) => StructureReading;

export interface StructureParams {
  /** The notation the text is written in — the key {@link StageCtx.readers} is looked up by. */
  notation: string;
  /**
   * The name of the signal carrying the text. Exactly one of `from` / `text` — a node that had both
   * would silently prefer one, and which one it preferred would be invisible in the graph.
   */
  from?: string;
  /** The text itself, when it is authored on this node rather than wired in. */
  text?: string;
  /** Literal settings handed to the reader (and readable as `params.<name>`). The node's own dials. */
  constants?: Record<string, number | string | boolean>;
  /** The name the derivation is published under (`signals.<name>` downstream). Defaults to the node id. */
  name?: string;
  /** Lower the member ceiling below {@link MAX_PRODUCED_MEMBERS}, as {@link ProducingParams.limit}. */
  limit?: number;
}

/** One branch of a router's decision: a test, and the nodes it turns on when the test holds. */
export interface RouterCase {
  /** An expression returning true/false. Reads `level` / `levelIndex` / `levels` / `members` / `signals`. */
  when: string;
  /** Node ids this case ENABLES. Every id any case names is in the router's domain; the rest are gated. */
  enable: string[];
  /** Human label for the dock. Defaults to the expression itself. */
  label?: string;
}

export interface RouterParams {
  language?: string;
  cases?: RouterCase[];
  /** Literal settings every case reads as `params.<name>`. */
  constants?: Record<string, number | string | boolean>;
}

/** What a router or chooser decided, and why — carried into {@link StagePlan.routing} so a view can explain it. */
export interface RouteDecision {
  /** The deciding node's id. */
  node: string;
  /** Node ids at least one matching case enabled. */
  on: string[];
  /**
   * Node ids that get `disabled`. For a router this is its domain minus what it enabled — the set it
   * NAMED. For a chooser it is the branches it passed over, already widened by
   * {@link import("./routing.js").gatedCone} to everything that exists only to feed them, so a view
   * reading this sees what was actually switched off rather than the case roots it was derived from.
   */
  off: string[];
  /**
   * What each case said and whether it held. `when` is the case's TEST: a router's boolean expression, or
   * a chooser's case name (the value its signal has to equal). One field, because a view renders the same
   * row either way — "this is what it took to select this branch" — and the deciding node's type says
   * which kind of test it is.
   */
  cases: { label: string; when: string; matched: boolean; enable: string[] }[];
  /**
   * For a `choose` node: the CASE NAME its signal selected. Absent for a router, which does not pick one
   * case — several of a router's cases can match at once, and their `enable` sets union.
   */
  picked?: string;
}

// ── The selector: many bundles in, one out ──────────────────────────────────────────────────────────

/**
 * One alternative a `choose` node can forward: a NAME, and the upstream node that supplies it.
 *
 * The case names its branch by NODE ID rather than by position on the Options channels. Position was the obvious
 * encoding and it is unsafe in exactly the way that matters: channel numbers move when a wire is dragged
 * re-orders it, and a document where "rigid" quietly became "soft" because two wires swapped is a bug with
 * no visible cause. A node id is stable, it is what the dock already draws, and a case naming an id that
 * is not wired in is a named error rather than an off-by-one.
 */
export interface ChooseCase {
  /** The case name the routing signal must produce to select this branch. */
  name: string;
  /** The upstream node whose `out` bundle this case forwards. Must be wired into `options`. */
  node: string;
  /** Human label for the dock. Defaults to the case name. */
  label?: string;
}

export interface ChooseParams {
  cases?: ChooseCase[];
  /**
   * WHICH published signal names the case, when several arrive on the `signal` port.
   *
   * Absent with exactly one signal wired in is not a default — it is the unambiguous reading of one wire.
   * Absent with SEVERAL is a named error, because picking one of them would be this node quietly deciding
   * the very thing it exists to be told.
   */
  signal?: string;
}

// ── The container: a subgraph as one node ───────────────────────────────────────────────────────────

/**
 * How deep containers may nest.
 *
 * Small on purpose, and a COST cap as much as a structural one: a container evaluates its subgraph inside
 * its own `evaluate`, and the graph it sits in is itself evaluated twice per compile (once for routing
 * decisions, once for the plan), so each level of nesting multiplies the work. Four levels is more
 * structure than any subsystem in this repo has ever needed, and is bounded by a factor a reader can hold.
 *
 * It is deliberately NOT sold as the containment-cycle guard, because it is not one: a container whose
 * params point at themselves is unreachable from any serialized document, and the substrate hashes a
 * node's params before calling `evaluate`, so such an object never gets this far. Exceeding this cap is a
 * named error on the node that exceeded it.
 */
export const MAX_CONTAINER_DEPTH = 4;

/**
 * The hard ceiling on how many iterations ONE temporal container may run.
 *
 * Large enough that a real iterative definition (a settling loop, a generation-by-generation population)
 * is expressible, small enough that hitting it is instant rather than a hang. A container may LOWER it
 * with `maxSteps`; it may not raise it, exactly as a `produce` node cannot raise its member ceiling and a
 * `code` node cannot raise its fuel.
 */
export const MAX_LOOP_STEPS = 1024;

/**
 * The ceiling on how many iterations EVERY temporal container in ONE evaluation may run BETWEEN THEM.
 *
 * The per-container cap is not enough on its own, and the reason is nesting: four levels of containers
 * each looping a thousand times is 10¹² evaluations, and every one of them is individually within
 * {@link MAX_LOOP_STEPS}. So the bound that actually holds is a SHARED counter, threaded down through
 * {@link StageCtx.loopFuel} exactly as `./expr.ts` threads one {@link import("./expr.js").Budget} through a
 * node that runs per member — one document evaluation, one fuel tank, and exhausting it is a named error
 * on the container that exhausted it rather than a browser tab that stops responding.
 */
export const MAX_LOOP_ITERATIONS = 4096;

export interface ContainerParams {
  /**
   * The nodes INSIDE this one. An ordinary `OpGraph` over this same registry — so a container's contents
   * are exactly as expressive as the document's own graph, including further containers.
   *
   * It lives in `params` rather than in the document's flat node map on purpose (see the header). The
   * practical consequence worth knowing: this subgraph is part of the container's structural hash, so an
   * edit anywhere inside dirties the container and its descendants and nothing else.
   */
  graph: OpGraph;
  /**
   * THE ITERATION CEILING — and, by its mere presence, what makes this container TEMPORAL.
   *
   * One trigger, not two. "This container loops" could have been a separate boolean, or could have been
   * inferred from a `done` wire, and either would have made the same document mean different things
   * depending on which signal a reader noticed first. Instead: `maxSteps` present ⟺ this is a fold, and a
   * `done` wire without one is a NAMED ERROR — a termination test with no bound is the one shape that can
   * hang the editor, so it is refused at the point it is authored rather than after a thousand iterations.
   *
   * Absent, the container is an ordinary boundary: its subgraph is evaluated ONCE and `done` is not
   * consulted (there is nothing for it to terminate). That is the whole of the pre-fold behaviour, so
   * every container ever authored keeps meaning exactly what it meant.
   */
  maxSteps?: number;
  /**
   * Seconds of model time ONE iteration advances — what makes the clock a quantity rather than a counter.
   *
   * Absent, it is the ENCLOSING clock's `dt` divided by `maxSteps`, so a container with no opinion divides
   * its parent's step: nest a 4-step container and its iterations sit at 0, ¼, ½, ¾ of the parent's step.
   * The document's own clock is `dt = 1` — one world step, dimensionless — because a compile has no wall
   * clock and inventing a second unit would make every nested `dt` a lie about what it is a fraction of.
   * An author working in seconds says so once, on the outermost container.
   *
   * Meaningless without `maxSteps` (a container that runs once advances nothing), and stating one there is
   * a named error rather than a value that quietly does nothing.
   */
  dt?: number;
}

/**
 * WHERE IN THE LOOP an iteration is — the value `inlet.time` publishes, and the reason time is an ordinary
 * datum here rather than a `dt` argument each solver interprets privately.
 *
 * Read in an expression as `signals.time.step` / `.time` / `.dt` once the inlet's Time port is wired into
 * something's Signals port. It is a record rather than a bare number because all three are needed and
 * separately: `step` counts iterations, `time` places them on a shared clock, `dt` is what one of them is
 * worth. Publishing only one of the three is what forces the other two to be reconstructed from constants
 * somewhere downstream, which is how two nodes end up disagreeing about what a step is.
 */
export interface StageClock {
  /** 0-BASED index of the iteration being evaluated. The first pass is `0`, so "n steps" is `step >= n-1`. */
  step: number;
  /** Model time at the START of this iteration — ABSOLUTE, i.e. the enclosing clock's time plus this
   *  container's own elapsed time, so a nested fold's clock composes with the one it sits inside. */
  time: number;
  /** Seconds this iteration advances. Constant across a container's iterations. */
  dt: number;
}

/**
 * The document's own clock: one step, at time zero, worth one unit.
 *
 * `dt = 1` and not `0`: a container that does not state a `dt` divides its parent's, and dividing zero
 * would make every nested clock read `time: 0` forever — a clock that is present, plausible and says
 * nothing, which is worse than no clock at all.
 */
export const DOCUMENT_CLOCK: StageClock = Object.freeze({ step: 0, time: 0, dt: 1 });

/**
 * The name the `inlet`'s Time port publishes its {@link StageClock} under — so an inner expression reads
 * `signals.time.step`. A published name rather than a reserved word in `./expr.ts`: the clock arrives the
 * way every other datum arrives, through a wire an author can see, and a graph that never wires the Time
 * port has no `time` in scope at all.
 */
export const LOOP_CLOCK_SIGNAL = "time";

/** The values arriving at a container's ports, as the `inlet` node inside it sees them. */
export interface StageBoundary {
  /** The bundle that arrived on the container's `in` port (iteration 0) or the outlet's (every later one). */
  in: Bundle;
  /**
   * The signals that arrived alongside it, ALREADY FLATTENED to a list.
   *
   * Flattened here rather than at each reader because this value goes round the loop: an iteration's
   * outlet signals become the next iteration's inlet signals, and a nested-array shape would grow one
   * level deeper every iteration until `signalsEnv` — which only looks one level down — silently stopped
   * seeing any of them. A fold's accumulator has to have the same shape as its seed.
   */
  signals: StageSignal[];
  /** Where in the loop this iteration is. Present even for a container that runs once — see {@link StageClock}. */
  clock: StageClock;
}

// ── The registry ─────────────────────────────────────────────────────────────────────────────────────

const P = {
  /** A group accepts BOTH bodies straight off the op-tree and bundles from upstream groups, so its inlet
   *  is deliberately untyped — this is the seam where geometry becomes a bundle. */
  objects: { id: "in", name: "Objects", type: "any" as PortType } satisfies Port,
  in: { id: "in", name: "In", type: BUNDLE } satisfies Port,
  /**
   * WHICH members this node acts on, as a WIRE instead of a 30-element array buried in params.
   *
   * A stage's member set is the single most important thing about it and it was invisible: `members:
   * ["structure:femur", …×30]` tells a reader nothing, and a graph made of such stages looks lump-sum
   * however many nodes it has. Wiring a `group` node into `select` says "this stage governs THAT named
   * set", and the dock draws it. Semantics compose with the param restrictions exactly as the two param
   * restrictions compose with each other: a member matching ANY present restriction is included, and a
   * CONNECTED-but-empty `select` selects nothing — the same rule as `members: []`.
   */
  select: { id: "select", name: "Members", type: BUNDLE } satisfies Port,
  signals: { id: "signals", name: "Signals", type: SIGNAL } satisfies Port,
  colliders: { id: "colliders", name: "Colliders", type: BUNDLE } satisfies Port,
  sources: { id: "sources", name: "Sources", type: "source" as PortType } satisfies Port,
  coarse: { id: "coarse", name: "Coarse", type: BUNDLE } satisfies Port,
  fine: { id: "fine", name: "Fine", type: BUNDLE } satisfies Port,
  out: { id: "out", name: "Out", type: BUNDLE } satisfies Port,
  /**
   * THE MATERIALIZED BUNDLE — an `output` tap's SECOND inlet, beside {@link P.in}.
   *
   * Two ports rather than one, because they answer two different questions and collapsing them destroys
   * the answer to the first. `in` says WHAT IS HERE and how each member is described — scale levels,
   * alternative descriptions, what governs each thing. `materialized` says WHICH DESCRIPTION THE SURFACE
   * ACTUALLY CONSUMES, with the bytes behind it.
   *
   * A viewport handed only triangles can no longer be asked what it is looking at; a viewport handed only
   * an abstract bundle has nothing to draw. Both are true at once and a tap must be able to say both.
   * This is the same separation the representation ladder exists to protect one level down: a member
   * carries every description of itself, and routing to one of them never discards the others.
   *
   * Deliberately BUNDLE-typed, not a new port type. What arrives is still a bundle of the same members —
   * their active representations simply carry a {@link DerivedFrom} and, once resolved, bytes. A distinct
   * type would need its own `resolution`, its own `solver`, its own everything, to say what a bundle
   * already says (`graph.ts` makes exactly this argument for {@link ParticleGraph}).
   */
  materialized: { id: "materialized", name: "Materialized", type: BUNDLE } satisfies Port,
  /**
   * A `choose` node's ALTERNATIVES — channels of bundles exactly one of which leaves the node.
   *
   * Named `options` rather than `in` because it is not a merge. Every other bundle channel set in this registry
   * consolidates what arrives (`mergeBundles`); this one is a set of mutually exclusive descriptions of the
   * same scene, and reading it as a union would produce a bundle that is every alternative at once.
   */
  options: { id: "options", name: "Options", type: BUNDLE } satisfies Port,
  /** The CATEGORICAL routing signal a `choose` node reads its case name from. */
  signal: { id: "case", name: "Case", type: SIGNAL } satisfies Port,
  /**
   * THE CLOCK, published by an `inlet` into the loop it bounds. Carries a {@link StageClock}.
   *
   * One of the three ports the boundary-symmetry check exempts, and the reason it is exempt is that it
   * flows one way ONLY: the clock is told to an iteration, never carried back out of it. A `time` port on
   * the outlet would be an iteration reporting what time it thinks it is, which is not a thing it knows.
   */
  time: { id: "time", name: "Time", type: SIGNAL } satisfies Port,
  /**
   * THE TERMINATION TEST, read out of the loop by an `outlet`. Carries a {@link StageSignal} whose value
   * must be a boolean.
   *
   * The mirror of {@link P.time}, and exempt for the mirrored reason: the answer to "is this finished"
   * leaves an iteration and is never fed back into one.
   */
  done: { id: "done", name: "Done", type: SIGNAL } satisfies Port,
};

/**
 * The CHANNEL SETS among {@link P}: the ports a stage node takes many upstreams on. A port holds one wire,
 * so each of these is a variable list of ports (`in.1 … in.N`, `graph/variadic.ts`) — "+ Channel" on the
 * node adds one. The rest of {@link P} are single ports.
 */
const asSet = (port: Port): VariadicPortSet => ({ id: port.id, name: port.name, type: port.type });
const V = {
  objects: asSet(P.objects),
  in: asSet(P.in),
  select: asSet(P.select),
  signals: asSet(P.signals),
  colliders: asSet(P.colliders),
  sources: asSet(P.sources),
  options: asSet(P.options),
  signal: asSet(P.signal),
};

/** The resolved values arriving on `port` (a channel set's channels in order, or the one port), wired ones only. */
function valuesInto(node: GraphNode, port: string, resolved: Record<string, unknown>): unknown[] {
  if (wireOf(node, port)) return [resolved[port]];
  const out: unknown[] = [];
  const values = orderedValues(node, port, resolved);
  const wires = orderedValuesWired(node, port);
  values.forEach((v, i) => wires[i] && out.push(v));
  return out;
}

/** Which of a channel set's channels hold a wire, index-aligned. */
function orderedValuesWired(node: GraphNode, port: string): boolean[] {
  const n = orderedValues(node, port, {}).length;
  const out: boolean[] = [];
  for (let i = 1; i <= n; i++) out.push(!!wireOf(node, variadicPortId(port, i)));
  return out;
}

/** An op's declared input ports in one list: its channel sets (as ports), then its single ports. */
function declaredInputs(def: OpDef<StageCtx>): Port[] {
  return [...(def.variadic ?? []).map((v) => ({ id: v.id, name: v.name, type: v.type })), ...def.inputs];
}

/** Evaluation context — everything a stage graph's nodes are HANDED rather than told to go and find. */
export interface StageCtx {
  /**
   * THE READER `group.features` IDS ARE LOOKED UP WITH. See {@link FeatureReader}.
   *
   * Handed in for exactly the reason {@link readers} is, and the reason is not convenience: what a
   * "feature" is, and which {@link ScaleLevel} and {@link ReprKind} one lifts to, are facts about a
   * DOCUMENT FORMAT. A 3D feature tree, an EDA schematic and a body atlas answer them differently, and a
   * substrate holding any one of those answers is a substrate that only works for one domain — the exact
   * shape of the mistake that put this module inside the 3D package to begin with.
   *
   * OPTIONAL, because `group` takes members two ways: `features` (ids resolved by this reader) and
   * `members` (declared outright, carrying their own representations — the atlas case, and the case any
   * domain whose members are countries, firms or people is in). A domain using the declared path has
   * nothing to read, and requiring a reader made it construct a fake one purely to satisfy a type.
   *
   * Absent + a group that declares `features` is an ERROR naming the node, not a silent empty bundle:
   * asking to look something up with nowhere to look is a mistake, and a bundle that quietly comes back
   * empty is indistinguishable from a subject that genuinely has no parts.
   */
  features?: FeatureReader;
  /**
   * The values a `container` injected for the subgraph currently being evaluated — what an `inlet` reads.
   *
   * Set ONLY by a container, for the one evaluation of its own subgraph. Absent means "this graph is not
   * inside anything", which is why an `inlet` at the top level is a named error rather than an empty
   * bundle: a boundary node with no boundary is a node that means nothing.
   */
  boundary?: StageBoundary;
  /** How many container boundaries deep this evaluation already is. See {@link MAX_CONTAINER_DEPTH}. */
  depth?: number;
  /**
   * The iteration fuel EVERY temporal container in this evaluation shares. See {@link MAX_LOOP_ITERATIONS}.
   *
   * Deliberately a MUTABLE counter passed down rather than a number passed down and a number returned: a
   * per-container allowance would be multiplied by nesting, which is the exact failure the cap exists to
   * prevent. Absent means "nothing has started a loop yet"; the outermost container creates the tank and
   * every container inside it inherits the same object, so four nested folds of a thousand steps each run
   * out of fuel after four thousand iterations in total and name the one that ran out.
   */
  loopFuel?: { iterations: number };
  /**
   * The NOTATION READERS this evaluation was given, keyed by notation — what a `structure` node parses
   * its text with. See {@link StructureReader}.
   *
   * Handed in rather than registered globally, and that is the whole point: a chemistry document's SMILES
   * reader lives in `chem/`, a netlist reader would live in the EDA package, and neither belongs in the
   * substrate. Registering them into a shared registry at import time would make whether a document
   * evaluates depend on which modules some other file happened to pull in, which is the one failure mode
   * that has no visible cause. Absent + a `structure` node is an ERROR naming the node and the notation.
   */
  readers?: Readonly<Record<string, StructureReader>>;
}

/**
 * Read a node's params as its type's param shape. `GraphNode.params` is deliberately opaque to the
 * substrate (`Record<string, unknown>`); each `OpDef` is the one thing that knows its own keys, so this
 * narrowing is the registry's job and lives here rather than being re-asserted at every call site.
 */
function paramsOf<T>(node: GraphNode, resolved?: Record<string, unknown>): T {
  return (resolved ? { ...literals(node), ...resolved } : literals(node)) as unknown as T;
}

function emptyBundle(): Bundle {
  return { members: [] };
}

/** Flatten a bundle input (one port or a channel set) into one member list, de-duplicated by member id (first wins). */
function mergeBundles(value: unknown): Bundle {
  const seen = new Map<string, ResolvedMember>();
  const take = (b: unknown): void => {
    const members = (b as Bundle | undefined)?.members;
    if (!Array.isArray(members)) return;
    for (const m of members) if (!seen.has(m.id)) seen.set(m.id, m);
  };
  if (Array.isArray(value)) for (const v of value) take(v);
  else take(value);
  return { members: [...seen.values()] };
}

/**
 * Turn an authored {@link BundleMember} into a resolved one (active = first declared representation).
 *
 * ONE function for both of `group`'s inputs — members declared on the node, and members a
 * {@link FeatureReader} looked up — because after the lookup they are the same kind of thing. A second
 * resolution path for the read half is how the two would drift.
 */
function resolveDeclared(m: BundleMember): ResolvedMember | null {
  const first = m.representations[0];
  if (!first) return null;
  return {
    id: m.id,
    name: m.name,
    layer: m.layer,
    active: first,
    representations: m.representations,
    governedBy: [],
  };
}

/**
 * Does this node act on the member? With NEITHER restriction present the node acts on everything on the
 * wire. Present-but-empty is a real answer, not a missing one: `members: []` selects nothing (a fluid
 * stage that emits from sources and integrates no body says exactly that). A member matching EITHER
 * restriction is included — the two are alternative ways of naming one subset, not a conjunction.
 *
 * Returns a PREDICATE rather than answering for one member, because the restriction lists are per NODE
 * and the question is asked per MEMBER. `members.includes(id)` inside the per-member loop is a linear
 * scan, so a stage naming k members over a wire carrying n of them costs O(n·k) — and the default graph
 * names EVERY body in every stage, which makes k = n. Hoisting the lookup sets into one call per node
 * evaluation makes it O(n + k). The hoist is the whole point: building these sets inside a per-member
 * `selects(m, r)` would allocate n times and be strictly slower than the scan it replaced.
 */
function selector(
  r: { layers?: string[]; members?: string[] } | undefined,
  wired?: Set<string> | undefined,
): (m: ResolvedMember) => boolean {
  const { layers, members } = r ?? {};
  if (layers === undefined && members === undefined && wired === undefined) return () => true;
  const byId = members ? new Set(members) : null;
  const byLayer = layers ? new Set(layers) : null;
  return (m) => !!byId?.has(m.id) || (!!m.layer && !!byLayer?.has(m.layer)) || !!wired?.has(m.id);
}

/**
 * The member ids arriving on a node's `select` port, or `undefined` when the port is UNCONNECTED.
 *
 * The distinction is the whole contract, and `resolvedInputs` cannot carry it: an unconnected port and a
 * port wired to a switched-off node both resolve to `undefined`, and they mean opposite things. Reading
 * the node's own `inputs` answers it exactly — a wire that exists is a restriction even when the thing on
 * the other end currently has nothing to say, which is why gating a select group off makes its stage
 * govern nothing rather than quietly govern everything.
 */
function wiredSelection(
  node: GraphNode,
  resolved: Record<string, unknown>,
): Set<string> | undefined {
  if (wiresInto(node, "select").length === 0) return undefined;
  return new Set(mergeBundles(valuesInto(node, "select", resolved)).members.map((m) => m.id));
}

/**
 * Pick the representation a `resolution` node routes a member to. Returns the chosen representation, or
 * `null` when the policy cannot be satisfied — the caller turns that into a NAMED error, never a silent
 * pass-through.
 */
export function selectRepresentation(
  m: ResolvedMember,
  p: ResolutionParams,
): Representation | null {
  const want = indexOfScale(p.level);
  const candidates = m.representations.filter((r) => !p.kind || r.kind === p.kind);
  if (candidates.length === 0) return null;
  if ((p.policy ?? "at-most") === "exact") {
    return candidates.find((r) => r.level === p.level) ?? null;
  }
  // "at-most": the FINEST representation that is not finer than the requested level.
  //
  // Only among representations on the SAME ladder as the request. A member can legitimately carry both —
  // a country with a `nation` economic state and a `mesh` of its borders — and "no finer than nation"
  // has no opinion whatsoever about a mesh. Comparing them would be arithmetic on incommensurable rungs
  // that happens to typecheck, and it would silently pick one.
  let best: Representation | null = null;
  let bestIdx = -1;
  for (const r of candidates) {
    if (!sameLadder(r.level, p.level)) continue;
    const i = indexOfScale(r.level);
    if (i > want || i < 0) continue;
    if (i > bestIdx) {
      best = r;
      bestIdx = i;
    }
  }
  return best;
}

/**
 * WHY a member could not be routed to a requested level. Only meaningful for a member
 * {@link selectRepresentation} just returned `null` for.
 *
 * The two are DIFFERENT MISTAKES WITH DIFFERENT FIXES, and collapsing them is how a body document ends up
 * reporting "no representation at household" — which reads as missing data and sends the author looking
 * for an asset that could never exist:
 *   • `"no-rung"`      — the member is described on the requested ladder, just not at (or above) that rung.
 *                        Fix: add a representation, or ask for a coarser rung.
 *   • `"cross-ladder"` — the requested level belongs to a vocabulary this member is not described in at
 *                        all. Fix: ask for a level on the member's own ladder. No asset fixes this.
 */
export type UnroutableReason = "no-rung" | "cross-ladder";

export function unroutableReason(m: ResolvedMember, p: ResolutionParams): UnroutableReason {
  const candidates = m.representations.filter((r) => !p.kind || r.kind === p.kind);
  // Nothing of the requested KIND at all is a missing rung, not a ladder mismatch: the member may well be
  // described on the requested ladder and simply never in that form.
  if (candidates.length === 0) return "no-rung";
  return candidates.some((r) => sameLadder(r.level, p.level)) ? "no-rung" : "cross-ladder";
}

/** One level coarser than `r`, from the same member and the same ladder — used when a budget is spent. */
function coarserThan(m: ResolvedMember, r: Representation): Representation | null {
  const i = indexOfScale(r.level);
  let best: Representation | null = null;
  let bestIdx = -1;
  for (const c of m.representations) {
    if (!sameLadder(c.level, r.level)) continue;
    const ci = indexOfScale(c.level);
    if (ci >= i || ci < 0) continue;
    if (ci > bestIdx) {
      best = c;
      bestIdx = ci;
    }
  }
  return best;
}

/** Name at most eight offenders, then say how many more — an error listing 117 ids names none of them. */
function nameList(ids: string[]): string {
  return ids.slice(0, 8).join(", ") + (ids.length > 8 ? ` (+${ids.length - 8} more)` : "");
}

// ── The environment an authored expression sees ──────────────────────────────────────────────────────

/**
 * Every scale tag → its position on ITS OWN ladder, so an expression can compare fidelities without any
 * stage-specific builtin: `levelIndex >= scale.organ` reads as "routed to organ or finer". Exposing the
 * ORDERING as data rather than as functions is what keeps `./expr.ts` domain-agnostic.
 */
const SCALE_INDEX: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(SCALE_LEVELS.map((l) => [l, indexOfScale(l)])),
);

/** One member, as an expression sees it. Data only — every field is a string, number, boolean or list. */
function memberEnv(m: ResolvedMember): ExprData {
  return {
    id: m.id,
    name: m.name ?? null,
    layer: m.layer ?? null,
    level: m.active.level,
    kind: m.active.kind,
    cost: m.active.cost ?? 0,
    source: m.active.source ?? null,
    /** Every rung this member is described at — how an expression asks "could this go molecular?". */
    levels: m.representations.map((r) => r.level),
    kinds: m.representations.map((r) => r.kind),
    quantities: toExprData(m.quantities ?? {}),
    governedBy: m.governedBy.map((g) => String(g.solver)),
    /** The member this one was expanded from, and the members it aggregates — see {@link MemberLineage}. */
    parent: m.lineage?.parent ?? null,
    parts: m.lineage?.parts ?? [],
  };
}

/**
 * The bundle, as an expression sees it.
 *
 * `levelIndex` is the FINEST rung anything on the wire was routed to, not an average and not the request:
 * a bundle is heterogeneous by design (a member with no tissue description sits at organ while its
 * neighbour is at tissue), so "the detail this was routed to" can only honestly mean "the deepest anything
 * reached". That is also the reading a router wants — a spatial stage is worth engaging as soon as
 * ANYTHING is spatial.
 */
function bundleEnv(bundle: Bundle): ExprEnv {
  const levels: Record<string, number> = {};
  let finest: string | null = null;
  let finestIdx = -1;
  for (const m of bundle.members) {
    const l = m.active.level;
    levels[l] = (levels[l] ?? 0) + 1;
    const i = indexOfScale(l);
    if (i > finestIdx) {
      finestIdx = i;
      finest = l;
    }
  }
  return {
    members: bundle.members.map(memberEnv),
    // NOT `count` — that is a builtin, and a name bound in the environment wins over one, so calling
    // `count(xs)` in a graph that also published `count` would fail with a baffling "is a number, not a
    // function". Environment names and builtin names share one namespace; keeping them disjoint is the
    // fix, because the alternative (a call preferring the builtin when the bound value is not callable)
    // makes which `count` you got depend on its type.
    memberCount: bundle.members.length,
    levels,
    level: finest,
    levelIndex: finestIdx,
    ladder: finest ? ladderNameOf(finest) : null,
    scale: { ...SCALE_INDEX },
  };
}

/**
 * How deep a signal value may nest before {@link eachSignal} stops looking. Four is two boundary walls'
 * worth of list-in-list, which is more than any wiring reaches; the cap exists so a malformed value can
 * never make this recurse without end.
 */
const MAX_SIGNAL_NESTING = 4;

/**
 * Visit every {@link StageSignal} in a resolved port value, however deeply it is listed.
 *
 * RECURSIVE, and it has to be. A `signals` port is a channel set, so it arrives as a LIST — and a boundary
 * node republishes that list as one value, so a wire crossing a container wall carries a list of lists,
 * and a fold carries it round a loop where it would gain a level per iteration. A single-level reader
 * (what this used to be) does not report any of that: it simply sees no signal named anything, and the
 * expression downstream fails with "no field", three nodes away from the wall that caused it. Flattening
 * at every read is what lets the same wire mean the same thing on both sides of a boundary.
 */
function eachSignal(value: unknown, visit: (s: StageSignal) => void, depth = 0): void {
  if (Array.isArray(value)) {
    if (depth >= MAX_SIGNAL_NESTING) return;
    for (const v of value) eachSignal(v, visit, depth + 1);
    return;
  }
  const s = value as StageSignal | undefined;
  if (s && typeof s.name === "string") visit(s);
}

/** Merge the `signals` channels into one record, keyed by each signal's published name. */
function signalsEnv(value: unknown): ExprData {
  const out: Record<string, ExprData> = {};
  eachSignal(value, (s) => {
    out[s.name] = s.value;
  });
  return out;
}

/** A code node's result in `"member"` scope: a record of finite numbers, or a named failure. */
function asQuantities(value: ExprData, memberId: string): Record<string, number> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `a member-scope code node must produce a record of numbers like \`{ resistance: … }\` — for ` +
        `"${memberId}" it produced ${Array.isArray(value) ? "a list" : typeof value}`,
    );
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`quantity "${k}" for "${memberId}" is not a finite number`);
    }
    out[k] = v;
  }
  return out;
}

// ── Reading an authored program's output back as MEMBERS ─────────────────────────────────────────────
//
// This is the whole surface area of the producing nodes, and every check in it exists because the
// alternative is a member that is subtly wrong rather than a node that is loudly broken. An unknown scale
// tag makes `indexOfScale` return -1 and quietly breaks every `at-most` route downstream; a duplicate key
// makes one of two objects vanish into a de-dup; a key with a space in it is a member nothing can
// reference. All of them are cheap to catch here and expensive to diagnose anywhere else.

const SCALE_SET: ReadonlySet<string> = new Set<string>(SCALE_LEVELS);
const KIND_SET: ReadonlySet<string> = new Set<string>(REPR_KINDS);

/** How an authored value reads in an error message. */
function describeData(v: ExprData | undefined): string {
  if (v === undefined) return "absent";
  if (v === null) return "null";
  if (Array.isArray(v)) return "a list";
  return typeof v === "object" ? "a record" : `a ${typeof v}`;
}

function asDataRecord(v: ExprData | undefined, what: string): Record<string, ExprData> {
  if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`${what} must be a record, but is ${describeData(v)}`);
  }
  return v;
}

function optionalString(v: ExprData | undefined, field: string, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string")
    throw new Error(`${what}: "${field}" must be a string, got ${describeData(v)}`);
  return v;
}

/** A finite number, or a named failure. */
function readNumber(v: ExprData | undefined, field: string, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`${what}: "${field}" must be a finite number, got ${describeData(v)}`);
  }
  return v;
}

/**
 * One authored {@link ParticleGraph} → a checked one.
 *
 * Every refusal here is a population that would be subtly wrong rather than loudly broken: a particle
 * with no position is a row in a table pretending to be a place, a link naming a particle that is not
 * there is an edge to nothing, and a duplicate id is two particles one of which nothing can address.
 * All three are cheap to see now and invisible in whatever renders the result.
 */
export function readParticleGraph(v: ExprData, what: string): ParticleGraph {
  const rec = asDataRecord(v, `${what}: "particles"`);
  const list = rec.particles;
  if (!Array.isArray(list)) {
    throw new Error(
      `${what}: a particle graph is \`{ particles: [ … ], links: [ … ] }\`; its "particles" is ` +
        `${describeData(list)}`,
    );
  }
  if (list.length === 0) {
    throw new Error(
      `${what}: a particle graph with no particles is not a coarse description of a population — it is a ` +
        `description that failed to read one. Leave \`particles\` off, or say what went wrong.`,
    );
  }
  if (list.length > MAX_PARTICLES) {
    throw new Error(
      `${what}: ${list.length} particles ride on this description and the ceiling is ${MAX_PARTICLES}. A ` +
        `population this size is a dataset, not something a node constructed — put it behind a feature or ` +
        `an asset, where nothing has to carry it through every evaluation.`,
    );
  }
  const particles: Particle[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const p = asDataRecord(item, `${what}: each particle`);
    const id = optionalString(p.id, "id", what);
    if (!id) throw new Error(`${what}: a particle has no \`id\`, so nothing can name it`);
    if (seen.has(id)) throw new Error(`${what}: the particle id "${id}" appears twice`);
    seen.add(id);
    const type = optionalString(p.type, "type", what);
    if (!type) {
      throw new Error(
        `${what}: the particle "${id}" has no \`type\`. A particle with no species is a point, and every ` +
          `solver that reads a population starts from what its members are.`,
      );
    }
    const state = asDataRecord(p.state, `${what}: "${id}"'s state`);
    const at = state.position;
    if (!Array.isArray(at) || at.length !== 3) {
      throw new Error(
        `${what}: the particle "${id}" has no 3-component \`state.position\`. Position is what makes this ` +
          `a particle rather than a table row.`,
      );
    }
    const position: [number, number, number] = [
      readNumber(at[0], "position.x", what),
      readNumber(at[1], "position.y", what),
      readNumber(at[2], "position.z", what),
    ];
    const particle: Particle = { id, type, state: { position } };
    if (state.quantities !== undefined && state.quantities !== null) {
      const q = asDataRecord(state.quantities, `${what}: "${id}"'s quantities`);
      const out: Record<string, number> = {};
      for (const [k, value] of Object.entries(q))
        out[k] = readNumber(value, `quantities.${k}`, what);
      if (Object.keys(out).length) particle.state.quantities = out;
    }
    particles.push(particle);
  }

  const rawLinks = rec.links;
  if (!Array.isArray(rawLinks)) {
    throw new Error(
      `${what}: a particle graph's "links" is ${describeData(rawLinks)}. An unlinked population states ` +
        `that with an empty list — absent would be indistinguishable from a reader that forgot them.`,
    );
  }
  const links: ParticleLink[] = rawLinks.map((item) => {
    const l = asDataRecord(item, `${what}: each link`);
    const a = readNumber(l.a, "a", what);
    const b = readNumber(l.b, "b", what);
    if (
      !Number.isInteger(a) ||
      !Number.isInteger(b) ||
      a < 0 ||
      b < 0 ||
      a >= particles.length ||
      b >= particles.length
    ) {
      throw new Error(
        `${what}: a link joins ${a} and ${b}, and this population has ${particles.length} particles`,
      );
    }
    if (a === b) throw new Error(`${what}: a link joins particle ${a} to itself`);
    const link: ParticleLink = { a: Math.min(a, b), b: Math.max(a, b) };
    const type = optionalString(l.type, "type", what);
    if (type) link.type = type;
    if (l.weight !== undefined && l.weight !== null)
      link.weight = readNumber(l.weight, "weight", what);
    return link;
  });
  return { particles, links };
}

/** One authored representation → a checked {@link Representation}. */
function readRepresentation(v: ExprData, what: string): Representation {
  const r = asDataRecord(v, `${what}: each representation`);
  const level = optionalString(r.level, "level", what);
  if (!level || !SCALE_SET.has(level)) {
    throw new Error(
      `${what}: "${level ?? "(absent)"}" is not a scale level. A representation must name one of: ` +
        `${SCALE_LEVELS.join(", ")} — an unrecognised tag sits on no ladder, so every later route past it ` +
        `would silently decline to match it.`,
    );
  }
  const kind = optionalString(r.kind, "kind", what);
  if (!kind || !KIND_SET.has(kind)) {
    throw new Error(
      `${what}: "${kind ?? "(absent)"}" is not a representation kind. One of: ${REPR_KINDS.join(", ")}.`,
    );
  }
  const out: Representation = { level: level as ScaleLevel, kind: kind as ReprKind };
  const feature = optionalString(r.feature, "feature", what);
  if (feature) out.feature = feature;
  const asset = optionalString(r.asset, "asset", what);
  if (asset) out.asset = asset;
  if (r.cost !== undefined && r.cost !== null) {
    if (typeof r.cost !== "number" || !Number.isFinite(r.cost)) {
      throw new Error(`${what}: "cost" must be a finite number, got ${describeData(r.cost)}`);
    }
    out.cost = r.cost;
  }
  const source = optionalString(r.source, "source", what);
  if (source) out.source = source;
  // `null` reads as ABSENT, deliberately. An authored program has no way to leave a key out
  // conditionally — there is no `if` at the record level — so a rule shared by two producers, one of
  // which carries a constructed population and one of which does not, writes `get(row, 'particles', null)`
  // and means "there is none here".
  if (r.particles !== undefined && r.particles !== null) {
    out.particles = readParticleGraph(r.particles, `${what}: "particles"`);
  }
  if (r.params !== undefined && r.params !== null) {
    out.params = asDataRecord(r.params, `${what}: "params"`) as Record<string, unknown>;
  }
  return out;
}

/**
 * A reader's own {@link Representation} → the same value, checked.
 *
 * It runs the SAME {@link readParticleGraph} an authored program's output goes through, rather than
 * trusting the reader's types. Two reasons, and the second is the load-bearing one: a `StructureReader` is
 * an interface a domain implements, so "it is TypeScript" says nothing about whether it was written with
 * types on; and a population that is checked on one path and not the other is a population whose
 * guarantees depend on which node produced it, which is exactly the kind of fact no consumer can rely on.
 */
function checkRepresentation(r: Representation, what: string): Representation {
  if (!SCALE_SET.has(r.level)) throw new Error(`${what}: "${r.level}" is not a scale level`);
  if (!KIND_SET.has(r.kind)) throw new Error(`${what}: "${r.kind}" is not a representation kind`);
  if (!r.particles) return r;
  if (r.kind !== "atoms" && r.kind !== "particles") {
    throw new Error(
      `${what}: a "${r.kind}" description carries a particle population. Only "atoms" and "particles" ARE ` +
        `a population of typed points; a mesh generated FROM particles or a volume sampled AT them is a ` +
        `different quantity, and hanging the points off it claims the mesh is the particles.`,
    );
  }
  return { ...r, particles: readParticleGraph(toExprData(r.particles), what) };
}

/** One authored object definition, before it is given an id. */
interface MemberSpec {
  key: string;
  name?: string;
  layer?: string;
  representations: Representation[];
}

/** The ceiling this node actually operates under. A node may lower the cap; it may never raise it. */
function producedLimit(limit: number | undefined, what: string): number {
  if (limit === undefined) return MAX_PRODUCED_MEMBERS;
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error(`${what}: \`limit\` must be a whole number of members, got ${limit}`);
  }
  return Math.min(limit, MAX_PRODUCED_MEMBERS);
}

/** An authored program's value → the object definitions it declares. Throws a NAMED error on anything else. */
function readMemberSpecs(value: ExprData, what: string, limit: number): MemberSpec[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `${what} must produce a LIST of object definitions like ` +
        `\`[{ key: "…", representations: [{ level: "organ", kind: "mesh" }] }]\`, but produced ` +
        `${describeData(value)}`,
    );
  }
  if (value.length > limit) {
    throw new Error(
      `${what} produced ${value.length} objects and its ceiling is ${limit}. This is refused rather than ` +
        `truncated — a producer that quietly stops part-way has built a scene that is wrong in a way no ` +
        `error names. Narrow what it generates, or raise \`limit\` (up to ${MAX_PRODUCED_MEMBERS}).`,
    );
  }
  const specs: MemberSpec[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const rec = asDataRecord(item, `${what}: each produced object`);
    const key = optionalString(rec.key, "key", what);
    if (!key || !PRODUCED_KEY.test(key)) {
      throw new Error(
        `${what}: ${key === undefined ? "an object has no `key`" : `"${key}" is not a usable object key`}. ` +
          `A key starts with a letter or digit and may then use letters, digits and \`_ . : / -\` (max 120) ` +
          `— it becomes part of a member id that other nodes have to be able to write down.`,
      );
    }
    if (seen.has(key)) {
      throw new Error(
        `${what} produced the key "${key}" twice. Ids must be unique AND reproducible; two objects sharing ` +
          `one id means whichever arrives second silently disappears into the de-dup.`,
      );
    }
    seen.add(key);
    const reps = rec.representations;
    if (!Array.isArray(reps) || reps.length === 0) {
      throw new Error(
        `${what}: "${key}" declares no representations. An object with no description of itself cannot be ` +
          `routed, rendered or solved — it is a name with nothing behind it.`,
      );
    }
    const spec: MemberSpec = {
      key,
      representations: reps.map((r) => readRepresentation(r, `${what}: "${key}"`)),
    };
    const name = optionalString(rec.name, "name", what);
    if (name) spec.name = name;
    const layer = optionalString(rec.layer, "layer", what);
    if (layer) spec.layer = layer;
    specs.push(spec);
  }
  return specs;
}

/** The namespace a node's produced ids sit in — its authored `prefix`, or its own id. */
function producedPrefix(prefix: string | undefined, node: GraphNode, what: string): string {
  const value = prefix ?? node.id;
  if (!PRODUCED_KEY.test(value)) {
    throw new Error(`${what}: "${value}" is not a usable id prefix — same rule as an object key`);
  }
  return value;
}

/** Refuse a produced id that already exists on the wire — the collision must be the author's to fix. */
function claimId(taken: Set<string>, id: string, what: string): void {
  if (taken.has(id)) {
    throw new Error(
      `${what} produced "${id}", which is already a member on this wire. Two different things under one id ` +
        `is not a merge — it is one of them disappearing.`,
    );
  }
  taken.add(id);
}

/** Parse a program, turning a syntax error into a message that says WHICH node field is wrong. */
function compile(source: string, what: string): Program {
  if (typeof source !== "string" || !source.trim()) {
    throw new Error(
      `${what} is empty — a node that computes nothing should be deleted, not left blank`,
    );
  }
  try {
    return parseExpression(source);
  } catch (err) {
    throw new Error(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function run(program: Program, env: ExprEnv, budget: Budget, what: string): ExprData {
  try {
    return evalProgram(program, env, budget);
  } catch (err) {
    throw new Error(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Refuse any language but the one that is safe to evaluate unconditionally. */
function requireExprLanguage(language: string | undefined, nodeType: string): void {
  const lang = language ?? EXPR_LANGUAGE;
  if (lang === EXPR_LANGUAGE) return;
  throw new Error(
    `a ${nodeType} node cannot run "${lang}". Document evaluation is pure, synchronous and runs on ` +
      `whatever machine opened the file, so the only language it accepts is "${EXPR_LANGUAGE}" — which ` +
      `has no host access, no IO and a hard step budget, and is therefore safe to run from a document ` +
      `anyone sent you. A real host language needs an isolated sandbox and an async call; run it through ` +
      `the code-execution service and wire its result in, rather than evaluating it here.`,
  );
}

// ── What a `choose` node needs that no other node here does ──────────────────────────────────────────

/**
 * A node's bindings on one port, PAIRED with the value each one resolved to.
 *
 * Every other node in this registry reads a channel set's values and immediately merges them into one bundle,
 * forgetting which wire carried what.
 * A chooser cannot: its whole job is to tell the wires apart. Pairing them here is also the only way to
 * distinguish an input that arrived EMPTY from one that arrived from a switched-off node — `undefined`
 * survives the pairing, and `mergeBundles` would have turned both into `{ members: [] }`.
 */
function alignedInputs(
  node: GraphNode,
  resolved: Record<string, unknown>,
  port: string,
): { binding: PortBinding; value: unknown }[] {
  const one = wireOf(node, port);
  if (one) return [{ binding: one, value: resolved[port] }];
  const out: { binding: PortBinding; value: unknown }[] = [];
  const n = orderedValues(node, port, {}).length;
  for (let i = 1; i <= n; i++) {
    const id = variadicPortId(port, i);
    const binding = wireOf(node, id);
    if (binding) out.push({ binding, value: resolved[id] });
  }
  return out;
}

/** Every {@link StageSignal} arriving on a port, in wire order, flattened — see {@link eachSignal}. */
function signalList(value: unknown): StageSignal[] {
  const out: StageSignal[] = [];
  eachSignal(value, (s) => out.push(s));
  return out;
}

/**
 * Read the CASE NAME a chooser was told to take.
 *
 * The two refusals here are the whole contract of a categorical selector. A signal that is not a string is
 * refused rather than coerced: an index would make the choice depend on the order the cases happen to be
 * listed in, so "1" would mean a different branch the moment someone reorders them, and a boolean or a
 * record is a program that computed something other than a decision. A string naming no declared case is
 * refused rather than falling back to the first: a typo'd case name that silently selects an alternative is
 * a document that runs the wrong physics and never says so — which is the exact failure the rest of this
 * file spends its length preventing.
 */
function readCaseSignal(
  value: unknown,
  wanted: string | undefined,
  cases: ChooseCase[],
  what: string,
): string {
  const signals = signalList(value);
  let signal: StageSignal | undefined;
  if (wanted !== undefined) {
    signal = signals.find((s) => s.name === wanted);
    if (!signal) {
      throw new Error(
        `${what} reads the signal "${wanted}", and nothing by that name arrives on its Case port` +
          (signals.length
            ? ` — what does arrive is: ${nameList(signals.map((s) => s.name))}`
            : " (nothing is wired in)"),
      );
    }
  } else if (signals.length === 1) {
    signal = signals[0]!;
  } else if (signals.length === 0) {
    throw new Error(
      `${what} has nothing wired into its Case port. A chooser is TOLD which alternative to take — it has ` +
        `no opinion of its own, and defaulting to one of its branches would make the choice invisible.`,
    );
  } else {
    throw new Error(
      `${what} receives ${signals.length} signals (${nameList(signals.map((s) => s.name))}) and does not say ` +
        `which one names its case. Set \`signal\` to one of them; picking one here would be this node ` +
        `deciding the very thing it exists to be told.`,
    );
  }
  const value2 = signal.value;
  if (typeof value2 !== "string") {
    throw new Error(
      `${what}: the signal "${signal.name}" is ${describeData(value2)}, and a case has to be NAMED. A number ` +
        `would select by position, so reordering the cases would silently change which branch runs; a case ` +
        `name means the same thing however the node is edited. Declared cases: ${nameList(
          cases.map((c) => c.name),
        )}.`,
    );
  }
  return value2;
}

/** The member ids on a bundle, sorted — the identity a chooser compares its alternatives by. */
function memberIds(b: Bundle): string[] {
  return b.members.map((m) => m.id).sort();
}

// ── The fold: reading a boundary back out, and the checks that keep it one ───────────────────────────

/**
 * The three ports that are NOT loop-carried, keyed by the node type that owns each.
 *
 * Every other port on the four boundary sides must appear on all four, in the same order and with the
 * same type — that is what {@link assertBoundarySymmetry} enforces, and what makes the container a fold
 * rather than a box with wires. These three are the stated exceptions, and each is one-directional for a
 * reason written on its {@link P} entry: the clock is told to an iteration, the done test is asked of one,
 * and the plan is read by the compiler rather than by any node at all.
 */
export const LOOP_CONTROL_PORTS: Readonly<Record<string, string>> = Object.freeze({
  inlet: "time",
  outlet: "done",
  container: "plan",
});

/** The ports of one boundary side, minus that side's loop-control port, as `id:type` pairs. */
function boundarySide(ports: readonly Port[], control: string): Port[] {
  return ports.filter((p) => p.id !== control);
}

/**
 * Refuse a registry whose four boundary sides have drifted apart.
 *
 * THE LOOP INVARIANT, checked instead of trusted. A temporal container feeds an iteration's `outlet` back
 * into the next iteration's `inlet` and, at termination, out through its own outputs — so the container's
 * inputs, the inlet's outputs, the outlet's inputs and the container's outputs are FOUR VIEWS OF ONE
 * VALUE. The moment one of them gains a port the others do not have, the feedback edge is a conversion:
 * some part of what an iteration produced cannot be what the next one reads, and the loop quietly folds a
 * smaller value than it claims to. That failure has no symptom at the boundary — it looks like a signal
 * that "does not arrive" three nodes downstream, in the second iteration only.
 *
 * Compared by POSITION and TYPE, never by id, because the ids deliberately differ: `in` on the outside of
 * the wall and `out` on the inside are the same value seen from its two sides. Position-and-type is also
 * exactly the pairing the node dock's `inferContainment` derives from this registry, so checking it here
 * is what stops the dock's idea of the boundary and this file's from ever disagreeing.
 *
 * Runs inside {@link createStageRegistry}, so there is no way to obtain a stage registry that has not
 * been checked — a registry built once at module load and then found to be wrong at the first fold would
 * be a load-time fact discovered at run time.
 */
export function assertBoundarySymmetry(registry: OpRegistry<StageCtx>): void {
  const container = registry.get("container");
  const inlet = registry.get("inlet");
  const outlet = registry.get("outlet");
  if (!container || !inlet || !outlet) {
    throw new Error(
      `a stage registry needs all three boundary types (container, inlet, outlet); missing: ` +
        `${[!container && "container", !inlet && "inlet", !outlet && "outlet"].filter(Boolean).join(", ")}`,
    );
  }
  const sides: { what: string; ports: Port[] }[] = [
    {
      what: "the container's inputs (what seeds iteration 0)",
      ports: boundarySide(declaredInputs(container), ""),
    },
    {
      what: "the inlet's outputs (what an iteration reads)",
      ports: boundarySide(inlet.outputs, LOOP_CONTROL_PORTS.inlet!),
    },
    {
      what: "the outlet's inputs (what an iteration produced)",
      ports: boundarySide(declaredInputs(outlet), LOOP_CONTROL_PORTS.outlet!),
    },
    {
      what: "the container's outputs (what leaves at termination)",
      ports: boundarySide(container.outputs, LOOP_CONTROL_PORTS.container!),
    },
  ];
  const shape = (s: { ports: Port[] }): string =>
    s.ports.map((p) => `${p.id}:${p.type}`).join(", ");
  const first = sides[0]!;
  for (const side of sides.slice(1)) {
    const same =
      side.ports.length === first.ports.length &&
      side.ports.every((p, i) => p.type === first.ports[i]!.type);
    if (same) continue;
    throw new Error(
      `the container boundary is not symmetric: ${first.what} carries [${shape(first)}] and ${side.what} ` +
        `carries [${shape(side)}]. These are four views of ONE value — an iteration's outlet becomes the ` +
        `next iteration's inlet — so a port on one side and not another means the loop silently folds ` +
        `less than it claims to, with no symptom until the second iteration. Add the port to all four ` +
        `sides, or, if it genuinely flows one way only, name it in LOOP_CONTROL_PORTS and say why.`,
    );
  }
}

/** The values arriving on one of a node's input ports, read back out of an already-evaluated graph. */
function boundValues(node: GraphNode, evaluated: EvaluateResult, port: string): unknown[] {
  return wiresInto(node, port).map((b) => evaluated.outputs[b.node]?.[b.port]);
}

/**
 * Read the loop's termination test. `null` when nothing is wired into `done` — a fixed-count loop.
 *
 * `done` is one port with one wire: several termination tests are combined in a `code` node (`a || b`),
 * where a reader can see whether the loop stops when ANY holds or when ALL do.
 */
function readDoneTest(outlet: GraphNode, evaluated: EvaluateResult, what: string): boolean | null {
  const b = wireOf(outlet, "done");
  if (!b) return null;
  const signal = evaluated.outputs[b.node]?.[b.port] as StageSignal | undefined;
  if (signal === undefined) {
    throw new Error(
      `${what}: the node supplying its Done test ("${b.node}") is switched off, so the loop has no way to ` +
        `be told it has finished. A router that gates a termination test has removed the only thing ` +
        `bounding the loop; that is refused rather than run to the ceiling and reported as convergence.`,
    );
  }
  if (typeof signal.value !== "boolean") {
    throw new Error(
      `${what}: its Done test produced ${describeData(signal.value)} and a loop stops or it does not. A ` +
        `number would have to be read as truthiness, which is how "0 iterations remaining" becomes "keep ` +
        `going" — write the comparison out (\`signals.time.step >= params.n\`) so the test is the value.`,
    );
  }
  return signal.value;
}

/** A temporal container's validated loop configuration, or `null` for an ordinary one-pass container. */
interface LoopConfig {
  maxSteps: number;
  dt: number;
}

/**
 * Validate `maxSteps`/`dt` against the subgraph they govern, BEFORE any iteration runs.
 *
 * Every refusal here is a shape that could otherwise only be discovered by running: a `done` with no
 * ceiling can only be found not to terminate by not terminating, and a `dt` on a container that runs once
 * is a number that silently does nothing. Both are cheap to see from the graph and expensive to diagnose
 * from a hung dock.
 */
function readLoopConfig(
  p: ContainerParams,
  outlet: GraphNode,
  outerClock: StageClock,
  what: string,
): LoopConfig | null {
  const hasDone = wiresInto(outlet, "done").length > 0;
  if (p.maxSteps === undefined) {
    if (hasDone) {
      throw new Error(
        `${what} wires a Done test but declares no \`maxSteps\`. A termination test with no ceiling is the ` +
          `one shape that can hang the editor — the test may simply never hold, and there would be nothing ` +
          `to notice that with. Give the loop a step ceiling; \`maxSteps\` is what makes a container ` +
          `temporal at all, and the test then says when it finishes EARLY.`,
      );
    }
    if (p.dt !== undefined) {
      throw new Error(
        `${what} declares a \`dt\` but no \`maxSteps\`, so it runs once and advances nothing. A step size ` +
          `for a container that does not step is a number that quietly does nothing; add \`maxSteps\`, or ` +
          `drop the \`dt\`.`,
      );
    }
    return null;
  }
  if (!Number.isInteger(p.maxSteps) || p.maxSteps < 1) {
    throw new Error(
      `${what}: \`maxSteps\` must be a whole number of iterations, at least 1 — got ${p.maxSteps}`,
    );
  }
  if (p.maxSteps > MAX_LOOP_STEPS) {
    throw new Error(
      `${what} asks for ${p.maxSteps} iterations and the ceiling is ${MAX_LOOP_STEPS}. Every iteration ` +
        `re-evaluates the whole subgraph, so this is refused rather than left to bog the editor down.`,
    );
  }
  if (p.dt !== undefined && (typeof p.dt !== "number" || !Number.isFinite(p.dt) || p.dt <= 0)) {
    throw new Error(`${what}: \`dt\` must be a positive, finite number of seconds — got ${p.dt}`);
  }
  return { maxSteps: p.maxSteps, dt: p.dt ?? outerClock.dt / p.maxSteps };
}

/**
 * The member as it goes ROUND the loop: everything it is, with each governing stage recorded once.
 *
 * A `solver` node inside a fold stamps `governedBy` on every iteration, so without this a four-step loop
 * hands out members governed four times by one stage. That is not a different fact from being governed
 * once — `compilePlan` already asks `.some(…)` — it is the same fact written four times, and it would
 * reach an author through `member.governedBy` in an expression and through every output tap. Which stages
 * govern a member is a property of the GRAPH; how many times the loop ran is not part of it.
 */
function foldMember(m: ResolvedMember): ResolvedMember {
  const seen = new Set<string>();
  const governedBy = m.governedBy.filter((g) =>
    seen.has(g.stage) ? false : (seen.add(g.stage), true),
  );
  return governedBy.length === m.governedBy.length ? m : { ...m, governedBy };
}

/**
 * Multiply every stage's rate by a temporal container's iteration count.
 *
 * THE ONE THING A FOLD SAYS TO THE RUNTIME. `SolverStage.substeps` already means "this stage runs n inner
 * steps per world step", so a container that iterates its contents n times is exactly a rate of n on
 * everything it contains — and because an inner container has already scaled its own stages before this
 * runs, nesting MULTIPLIES. A 3-step fold inside a 4-step fold is a stage at 12, which is what multi-rate
 * integration is, expressed as structure rather than as a number somebody kept in sync by hand.
 *
 * A factor of 1 returns the plan untouched, so nothing pays for a feature it does not use.
 */
function scalePlanRate(plan: StagePlan, factor: number): StagePlan {
  if (factor === 1) return plan;
  return {
    ...plan,
    stages: plan.stages.map((s) => ({ ...s, substeps: (s.substeps ?? 1) * factor })),
  };
}

// ── Splicing a container's inner plan into the document's ────────────────────────────────────────────

/**
 * Re-key an inner {@link StagePlan} under the container that produced it: `container/innerNode`.
 *
 * The ids in a plan are NODE ids — the handles the runtime keys a solver instance by — and two containers
 * built from the same template genuinely contain the same inner ids. Prefixing is what keeps them distinct
 * without renaming anything in the document, and it reads as provenance rather than as a fresh identifier,
 * exactly like the `parent/key` ids an `expand` node mints. MEMBER ids are deliberately left alone: a
 * member is a physical thing whose identity is global to the document, and a container is a place in the
 * graph, not a namespace for the world.
 */
function prefixPlan(plan: StagePlan, prefix: string): StagePlan {
  const q = (id: string): string => `${prefix}/${id}`;
  return {
    stages: plan.stages.map((s) => ({ ...s, id: q(s.id) })),
    couplings: plan.couplings.map((c) => ({ ...c, id: q(c.id) })),
    outputs: plan.outputs.map((o) => ({ ...o, id: q(o.id) })),
    errors: Object.fromEntries(Object.entries(plan.errors).map(([k, v]) => [q(k), v])),
    routing: plan.routing.map((r) => ({
      ...r,
      node: q(r.node),
      on: r.on.map(q),
      off: r.off.map(q),
      cases: r.cases.map((c) => ({ ...c, enable: c.enable.map(q) })),
    })),
    loops: plan.loops.map((l) => ({ ...l, node: q(l.node) })),
  };
}

/** A container's default contents: an inlet wired straight to an outlet, so a fresh one is a pass-through. */
export function emptyContainerGraph(): OpGraph {
  return {
    id: "sub",
    nodes: {
      inlet_0: { id: "inlet_0", type: "inlet", inputs: {}, meta: { x: 0, y: 0 } },
      outlet_0: {
        id: "outlet_0",
        type: "outlet",
        inputs: { "in.1": wire("inlet_0", "out") },
        meta: { x: 240, y: 0 },
      },
    },
    meta: { domain: "stage" },
  };
}

/** The 3D STAGE registry — one `OpDef` per stage node type. Module-stable: build once, reuse. */
export function createStageRegistry(): OpRegistry<StageCtx> {
  const registry = createOpRegistry<StageCtx>();

  registry.register({
    type: "group",
    category: "bundle",
    inputs: [],
    variadic: [V.objects],
    outputs: [P.out],
    defaultInputs: () => ({ features: [] }) satisfies GroupParams,
    evaluate: (node, resolved, ctx) => {
      const p = paramsOf<GroupParams>(node, resolved);
      const upstream = mergeBundles(valuesInto(node, "in", resolved));
      const seen = new Map<string, ResolvedMember>(upstream.members.map((m) => [m.id, m]));
      const features = p.features ?? [];
      if (features.length && !ctx.features) {
        throw new Error(
          `${features.length} feature id(s) to look up and no document reader to look them up in — ` +
            `this evaluation was given no \`StageCtx.features\`, and a group whose members are not read ` +
            `out of a document should declare them via \`members\` instead`,
        );
      }
      for (const id of features) {
        if (seen.has(id)) continue;
        const read = ctx.features ? ctx.features(id) : null;
        const m = read ? resolveDeclared(read) : null;
        if (m) seen.set(id, m);
      }
      for (const declared of p.members ?? []) {
        if (seen.has(declared.id)) continue;
        const m = resolveDeclared(declared);
        if (m) seen.set(declared.id, m);
      }
      return { out: { members: [...seen.values()] } satisfies Bundle };
    },
  });

  // ── The generative half: nodes that CONSTRUCT members ────────────────────────────────────────────

  registry.register({
    type: "produce",
    category: "bundle",
    // NO bundle inlet, deliberately. A producer is a SOURCE, like `group` and `source`: it authors
    // objects from parameters and signals, and consolidating it with anything else is what `group`
    // already does. Giving it a pass-through inlet would have made "muted producer" ambiguous — is the
    // scene supposed to flow past it, or is there no scene? — and the honest answer for a node that only
    // ever synthesizes is that muting it contributes nothing. See `STAGE_BYPASS` in `./routing.ts`.
    inputs: [],
    variadic: [V.signals],
    outputs: [P.out],
    defaultInputs: () =>
      ({ language: EXPR_LANGUAGE, code: "[ ]", prefix: "object" }) satisfies ProduceParams,
    inputOptions: {
      language: [{ value: EXPR_LANGUAGE, label: "cagi-expr (sandbox-free, no host access)" }],
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<ProduceParams>(node, resolved);
      requireExprLanguage(p.language, "produce");
      const what = `produce node "${node.label ?? node.id}"`;
      const program = compile(p.code, what);
      const prefix = producedPrefix(p.prefix, node, what);
      const env: ExprEnv = {
        params: toExprData(p.constants ?? {}),
        signals: signalsEnv(valuesInto(node, "signals", resolved)),
        scale: { ...SCALE_INDEX },
      };
      const specs = readMemberSpecs(
        run(program, env, createBudget(), what),
        what,
        producedLimit(p.limit, what),
      );
      const taken = new Set<string>();
      const members = specs.map((s) => {
        const id = `${prefix}:${s.key}`;
        claimId(taken, id, what);
        const m: ResolvedMember = {
          id,
          active: s.representations[0]!,
          representations: s.representations,
          governedBy: [],
        };
        if (s.name) m.name = s.name;
        const layer = s.layer ?? p.layer;
        if (layer) m.layer = layer;
        return m;
      });
      return { out: { members } satisfies Bundle };
    },
  });

  registry.register({
    type: "structure",
    category: "bundle",
    // A SOURCE, like `produce` — it authors objects rather than transforming ones that arrived. Its one
    // inlet carries the TEXT (and anything else an expression published), because a notation written in
    // the document and a notation typed into a param node have to be the same node.
    inputs: [],
    variadic: [V.signals],
    outputs: [P.out, { id: "value", name: "Value", type: SIGNAL }],
    defaultInputs: () => ({ notation: "", text: "" }) satisfies StructureParams,
    evaluate: (node, resolved, ctx) => {
      const p = paramsOf<StructureParams>(node, resolved);
      const what = `structure node "${node.label ?? node.id}"`;
      if (typeof p.notation !== "string" || !p.notation.trim()) {
        throw new Error(
          `${what} names no notation. A structure node reads a text in SOME language; which one is not ` +
            `something to infer from the text.`,
        );
      }
      const hasText = typeof p.text === "string" && p.text.length > 0;
      const hasFrom = typeof p.from === "string" && p.from.length > 0;
      if (hasText === hasFrom) {
        throw new Error(
          hasText
            ? `${what} carries its own \`text\` AND reads the signal "${p.from}". One of them would silently ` +
                `win, and which one would be invisible in the graph — say exactly one.`
            : `${what} has neither a \`text\` of its own nor a \`from\` naming the signal that carries one.`,
        );
      }
      let text: string;
      if (hasText) {
        text = p.text!;
      } else {
        const signals = signalList(valuesInto(node, "signals", resolved));
        const found = signals.find((s) => s.name === p.from);
        if (!found) {
          throw new Error(
            `${what} reads the signal "${p.from}", and nothing by that name arrives on its Signals port` +
              (signals.length
                ? ` — what does arrive is: ${nameList(signals.map((s) => s.name))}`
                : " (nothing is wired in)"),
          );
        }
        if (typeof found.value !== "string") {
          throw new Error(
            `${what}: the signal "${p.from}" is ${describeData(found.value)} and a notation is TEXT. A node ` +
              `that stringified it here would parse whatever a number happened to print as.`,
          );
        }
        text = found.value;
      }

      const reader = ctx.readers?.[p.notation];
      if (!reader) {
        const have = Object.keys(ctx.readers ?? {});
        throw new Error(
          `${what} is written in "${p.notation}", and this evaluation was given no reader for it` +
            (have.length ? ` — it has: ${nameList(have)}` : " (no readers at all)") +
            `. A notation is read by code, not by an expression, so the reader is handed to the ` +
            `evaluation; compile this document with the readers its domain supplies.`,
        );
      }

      const constants = p.constants ?? {};
      let reading: StructureReading;
      try {
        reading = reader(text, constants);
      } catch (err) {
        throw new Error(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const declared = reading?.members;
      if (!Array.isArray(declared) || declared.length === 0) {
        throw new Error(
          `${what}: the "${p.notation}" reader declared no objects. A text that names nothing is a text ` +
            `that failed to read, and an empty bundle here looks exactly like a subject with no parts.`,
        );
      }
      const limit = producedLimit(p.limit, what);
      if (declared.length > limit) {
        throw new Error(
          `${what}: the "${p.notation}" reader declared ${declared.length} objects and its ceiling is ${limit}`,
        );
      }
      const taken = new Set<string>();
      const members = declared.map((m) => {
        if (typeof m?.id !== "string" || !PRODUCED_KEY.test(m.id)) {
          throw new Error(
            `${what}: "${String(m?.id)}" is not a usable member id — same rule as an object key`,
          );
        }
        claimId(taken, m.id, what);
        const reps = m.representations;
        if (!Array.isArray(reps) || reps.length === 0) {
          throw new Error(
            `${what}: "${m.id}" declares no representations — it is a name with nothing behind it`,
          );
        }
        const representations = reps.map((r) => checkRepresentation(r, `${what}: "${m.id}"`));
        const out: ResolvedMember = {
          id: m.id,
          active: representations[0]!,
          representations,
          governedBy: [],
        };
        if (m.name) out.name = m.name;
        if (m.layer) out.layer = m.layer;
        return out;
      });
      return {
        out: { members } satisfies Bundle,
        value: { name: p.name ?? node.id, value: toExprData(reading.signal) } satisfies StageSignal,
      };
    },
  });

  registry.register({
    type: "expand",
    category: "bundle",
    inputs: [],
    variadic: [V.in, V.select, V.signals],
    outputs: [P.out],
    // `members: []` on a NEW node, deliberately. An expansion that produces no parts is an error (it
    // would delete the member it was expanding), and a node freshly dropped from the palette has no
    // program yet — so the default selects nothing and the node is inert until it is authored. The
    // loudness belongs to "you widened the selection and wrote no program", not to "you added a node".
    defaultInputs: () =>
      ({ language: EXPR_LANGUAGE, code: "[ ]", members: [] }) satisfies ExpandParams,
    inputOptions: {
      language: [{ value: EXPR_LANGUAGE, label: "cagi-expr (sandbox-free, no host access)" }],
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<ExpandParams>(node, resolved);
      requireExprLanguage(p.language, "expand");
      const what = `expand node "${node.label ?? node.id}"`;
      const program = compile(p.code, what);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      // ONE budget for the node, shared across every member it expands — the same rule as a code node,
      // for the same reason: a node's cost must be bounded by the node, not by the size of the scene.
      const budget = createBudget();
      const base: ExprEnv = {
        ...bundleEnv(bundle),
        params: toExprData(p.constants ?? {}),
        signals: signalsEnv(valuesInto(node, "signals", resolved)),
      };
      const selected = selector(p, wiredSelection(node, resolved));
      const limit = producedLimit(p.limit, what);
      const taken = new Set<string>(bundle.members.map((m) => m.id));
      const out: ResolvedMember[] = [];
      let produced = 0;

      for (const m of bundle.members) {
        if (!selected(m)) {
          out.push(m);
          continue;
        }
        const where = `${what}, expanding "${m.id}"`;
        const specs = readMemberSpecs(
          run(program, { ...base, member: memberEnv(m) }, budget, where),
          where,
          limit,
        );
        if (specs.length === 0) {
          throw new Error(
            `${where}: produced no parts. An expansion that produces nothing DELETES the member it was ` +
              `expanding, which is never what "expand" means — return \`null\` from the selection, or ` +
              `narrow this node's \`members\`/\`layers\`, to leave a member alone.`,
          );
        }
        produced += specs.length;
        if (produced > limit) {
          throw new Error(
            `${what} has produced ${produced} parts across the members it expanded, past its ceiling of ` +
              `${limit}. The ceiling is per NODE, not per member, so an expansion cannot grow with the scene.`,
          );
        }
        // The parent is REPLACED. It is not also kept: "the nation and its firms are both here" is a
        // double count, and every downstream sum would be twice what it should be.
        taken.delete(m.id);
        for (const s of specs) {
          const id = `${m.id}/${s.key}`;
          claimId(taken, id, where);
          const part: ResolvedMember = {
            id,
            active: s.representations[0]!,
            representations: s.representations,
            // Parts start UNGOVERNED and with no quantities. A stage that governed the parent did not
            // govern these — they did not exist when it ran — and the parent's quantities are the
            // parent's. Anything that should carry down is said by a `code` node or a `couple`.
            governedBy: [],
            lineage: { node: node.id, parent: m.id },
          };
          if (s.name) part.name = s.name;
          const layer = s.layer ?? m.layer;
          if (layer) part.layer = layer;
          out.push(part);
        }
      }
      return { out: { members: out } satisfies Bundle };
    },
  });

  registry.register({
    type: "aggregate",
    category: "bundle",
    inputs: [],
    variadic: [V.in, V.select, V.signals],
    outputs: [P.out],
    defaultInputs: () =>
      ({
        language: EXPR_LANGUAGE,
        code: "null",
        level: "organism",
        kind: "state",
      }) satisfies AggregateParams,
    inputOptions: {
      language: [{ value: EXPR_LANGUAGE, label: "cagi-expr (sandbox-free, no host access)" }],
      level: SCALE_LEVELS.map((l) => ({
        value: l,
        label: `${ladderNameOf(l) ?? "unknown"} · ${l}`,
      })),
      kind: REPR_KINDS.map((k) => ({ value: k, label: k })),
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<AggregateParams>(node, resolved);
      requireExprLanguage(p.language, "aggregate");
      const what = `aggregate node "${node.label ?? node.id}"`;
      if (!SCALE_SET.has(p.level)) {
        throw new Error(
          `${what}: "${p.level}" is not a scale level — an aggregate has to say which rung it sits at, ` +
            `from: ${SCALE_LEVELS.join(", ")}`,
        );
      }
      const program = compile(p.code, what);
      const prefix = producedPrefix(p.prefix, node, what);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      const budget = createBudget();
      const base: ExprEnv = {
        ...bundleEnv(bundle),
        params: toExprData(p.constants ?? {}),
        signals: signalsEnv(valuesInto(node, "signals", resolved)),
      };
      const selected = selector(p, wiredSelection(node, resolved));
      const limit = producedLimit(p.limit, what);

      interface Pending {
        key: string;
        name?: string;
        layer?: string;
        parts: ResolvedMember[];
      }
      const groups = new Map<string, Pending>();
      /** Output order: untouched members in place, each aggregate where its FIRST part sat. */
      const slots: (ResolvedMember | { group: string })[] = [];

      for (const m of bundle.members) {
        if (!selected(m)) {
          slots.push(m);
          continue;
        }
        const value = run(program, { ...base, member: memberEnv(m) }, budget, what);
        // `null` is "leave this one alone" — how a node aggregates part of a bundle and not the rest.
        if (value === null) {
          slots.push(m);
          continue;
        }
        const rec =
          typeof value === "string" ? { key: value } : asDataRecord(value, `${what}: its result`);
        const key = optionalString(rec.key, "key", what);
        if (!key || !PRODUCED_KEY.test(key)) {
          throw new Error(
            `${what}: "${m.id}" was assigned ${key === undefined ? "no aggregate key" : `the key "${key}"`}. ` +
              `An aggregate program returns a key string, a record \`{ key, name?, layer? }\`, or \`null\` ` +
              `to leave the member alone.`,
          );
        }
        let g = groups.get(key);
        if (!g) {
          g = { key, parts: [] };
          const name = optionalString(rec.name, "name", what);
          if (name) g.name = name;
          const layer = optionalString(rec.layer, "layer", what);
          if (layer) g.layer = layer;
          groups.set(key, g);
          slots.push({ group: key });
        }
        g.parts.push(m);
      }

      if (groups.size > limit) {
        throw new Error(`${what} formed ${groups.size} aggregates and its ceiling is ${limit}`);
      }

      const want = indexOfScale(p.level);
      const taken = new Set<string>(bundle.members.map((m) => m.id));
      for (const g of groups.values()) taken.delete(g.key);

      const build = (g: Pending): ResolvedMember => {
        // An aggregate must be on the SAME LADDER as its parts and no finer than any of them. Both are
        // named errors rather than a best effort, because both mean the word "aggregate" is being used
        // for something that is not one.
        const crossLadder = g.parts.filter((m) => !sameLadder(m.active.level, p.level));
        if (crossLadder.length) {
          const have = [
            ...new Set(crossLadder.map((m) => ladderNameOf(m.active.level) ?? "unknown")),
          ].join(" / ");
          throw new Error(
            `${what}: LADDER MISMATCH aggregating into "${p.level}" (the ${ladderNameOf(p.level) ?? "unknown"} ` +
              `ladder) from ${nameList(crossLadder.map((m) => m.id))}, which ${
                crossLadder.length === 1 ? "is" : "are"
              } described on the ${have} ladder. Rolling one vocabulary up into another is not aggregation.`,
          );
        }
        const tooCoarse = g.parts.filter((m) => indexOfScale(m.active.level) < want);
        if (tooCoarse.length) {
          throw new Error(
            `${what}: "${g.key}" would sit at "${p.level}", which is FINER than its own parts ` +
              `${nameList(tooCoarse.map((m) => `${m.id} (${m.active.level})`))}. An aggregate is coarser ` +
              `than what it aggregates, or it is not an aggregate.`,
          );
        }

        const costs = g.parts
          .map((m) => m.active.cost)
          .filter((c): c is number => typeof c === "number");
        const rep: Representation = { level: p.level, kind: p.kind ?? "state" };
        if (costs.length) rep.cost = costs.reduce((a, b) => a + b, 0);

        const id = `${prefix}:${g.key}`;
        claimId(taken, id, what);
        const layers = new Set(g.parts.map((m) => m.layer).filter((l): l is string => !!l));
        const member: ResolvedMember = {
          id,
          active: rep,
          representations: [rep],
          governedBy: [],
          // Sorted, so the record an author reads (and anything hashing it) is the same every evaluation
          // regardless of the order the parts happened to arrive on the wire.
          lineage: { node: node.id, parts: g.parts.map((m) => m.id).sort() },
        };
        if (g.name) member.name = g.name;
        // A layer only when the parts AGREE on one — an aggregate spanning three systems belongs to none
        // of them, and picking the first would put it in a layers panel it does not live in.
        const layer = g.layer ?? (layers.size === 1 ? [...layers][0] : undefined);
        if (layer) member.layer = layer;

        const summed: Record<string, number> = {};
        for (const name of p.sum ?? []) {
          const values = g.parts
            .map((m) => m.quantities?.[name])
            .filter((v): v is number => typeof v === "number");
          if (values.length) summed[name] = values.reduce((a, b) => a + b, 0);
        }
        if (Object.keys(summed).length) member.quantities = summed;
        return member;
      };

      const members = slots.map((s) => ("group" in s ? build(groups.get(s.group)!) : s));
      return { out: { members } satisfies Bundle };
    },
  });

  registry.register({
    type: "materialize",
    // `bundle`, NOT `output`. The category is what the Add menu groups by, and this node belongs beside
    // `resolution` — both answer "which description of this member do we proceed with". Filing it under
    // `output` would also break the registry invariant that `output` is a single-member category.
    category: "bundle",
    // The `select` port for the same reason `resolution` has one: WHICH members this node materializes is
    // the most important thing about it, and a 30-element array buried in params says nothing a reader
    // can see. No `signals` inlet — this node authors no expression.
    inputs: [],
    variadic: [V.in, V.select],
    outputs: [P.out],
    defaultInputs: () => ({ kind: "mesh", existing: "reuse" }) satisfies MaterializeParams,
    inputOptions: {
      kind: REPR_KINDS.map((k) => ({
        value: k,
        label: defaultTransformFor(k)
          ? `${k} (via ${defaultTransformFor(k)})`
          : `${k} (no default route)`,
      })),
      level: SCALE_LEVELS.map((l) => ({
        value: l,
        label: `${ladderNameOf(l) ?? "unknown"} · ${l}`,
      })),
      existing: [
        { value: "reuse", label: "reuse (skip members already described in this kind)" },
        { value: "force", label: "force (re-derive even when one exists)" },
      ],
      // NO `inputOptions.via`. A closed dropdown here would name today's registered transforms in the
      // substrate, which is exactly what `StageSolverKind` refuses to do for solver families: the
      // vocabulary belongs to whichever tier registers the transform, and this file must not hold a
      // list of them. Absent `via` resolves through `defaultTransformFor(kind)`.
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<MaterializeParams>(node, resolved);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      const wired = wiredSelection(node, resolved);
      const selected = selector(p, wired);
      const via = p.via ?? defaultTransformFor(p.kind);
      /** Members this node was asked to materialize that have no source description to derive FROM. */
      const noSource: string[] = [];

      const members = bundle.members.map((m) => {
        if (!selected(m)) return m;

        // Already described in the target kind. `reuse` routes to it; deriving a mesh from a mesh is
        // work that produces nothing, and pretending otherwise makes every graph pay for a no-op.
        if (p.existing !== "force") {
          const had = m.representations.find(
            (r) => r.kind === p.kind && (p.level === undefined || r.level === p.level),
          );
          if (had) return { ...m, active: had };
        }

        // A target kind with no canonical route and no explicit `via` cannot be derived. That is a
        // property of the ASK, not of this member — report it once, below, rather than per member.
        if (!via) {
          noSource.push(m.id);
          return m;
        }

        // Derive FROM the description this member is currently routed to. Using `active` rather than
        // hunting for a "best" source is deliberate: `resolution` is the node that decides which rung a
        // member proceeds at, and a materialize node that silently picked a different one would make the
        // upstream resolution a suggestion. Two nodes deciding one thing is two places to look.
        const from = m.active;
        if (!from) {
          noSource.push(m.id);
          return m;
        }
        if (from.kind === p.kind && p.existing !== "force") return m;

        const derived: Representation = {
          level: p.level ?? from.level,
          kind: p.kind,
          derived: { from, via, ...(p.options ? { params: p.options } : {}) },
          // The budget is carried onto the representation's own `cost` so the SAME ceiling machinery a
          // `resolution` node applies works downstream of here, and so a consumer can refuse a
          // materialization before paying for it rather than after.
          ...(p.budget !== undefined ? { cost: p.budget } : {}),
          // Provenance survives the derivation. A mesh tessellated from an atlas b-rep is still that
          // atlas's, and an export that cites the mesh must be able to cite where it came from.
          ...(from.source ? { source: from.source } : {}),
        };
        return {
          ...m,
          active: derived,
          // The derived description JOINS the member's descriptions rather than replacing them. That is
          // the ladder's central rule — routing to one description never discards the others — and it is
          // what lets a downstream `resolution` route back to the exact b-rep for an export.
          representations: [...m.representations, derived],
        };
      });

      if (noSource.length) {
        throw new Error(
          via
            ? `cannot materialize as "${p.kind}": no source description routed for ${nameList(noSource)}. ` +
                `A materialize node derives from the representation each member is CURRENTLY routed to; ` +
                `put a resolution node upstream, or restrict this node with layers/members.`
            : `cannot materialize as "${p.kind}": no transform is registered as the canonical route to ` +
                `that kind, and no "via" was named. Set params.via to a transform the host registers ` +
                `(registerRepresentationTransform), or target a kind with a default route.`,
        );
      }
      return { out: { members } satisfies Bundle };
    },
  });

  registry.register({
    type: "resolution",
    category: "bundle",
    inputs: [],
    variadic: [V.in, V.select],
    outputs: [P.out],
    defaultInputs: () => ({ level: "organ", policy: "at-most" }) satisfies ResolutionParams,
    inputOptions: {
      // Every rung of every ladder, LABELLED WITH ITS LADDER. `inputOptions` is static per OpDef, so this
      // list cannot narrow itself to the ladder the incoming bundle is actually described on — the widget
      // never sees a bundle. What it CAN do is stop the two vocabularies from looking like one ordering:
      // a bare `household` sitting three rows under `quantum` reads as "finer than quantum", and picking it
      // in a body document produces a node error. `economic · household` reads as a different vocabulary,
      // and the `evaluate` below names the ladder mismatch outright if it is picked anyway.
      level: SCALE_LEVELS.map((l) => ({
        value: l,
        label: `${ladderNameOf(l) ?? "unknown"} · ${l}`,
      })),
      policy: [
        { value: "at-most", label: "at most (finest not finer than target)" },
        { value: "exact", label: "exact (error if absent)" },
      ],
      kind: REPR_KINDS.map((k) => ({ value: k, label: k })),
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<ResolutionParams>(node, resolved);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      const wired = wiredSelection(node, resolved);
      /** Members described on this ladder that simply have no rung here — an asset/policy problem. */
      const noRung: string[] = [];
      /** Members described on ANOTHER ladder entirely — a vocabulary problem no asset can fix. */
      const crossLadder: string[] = [];
      /** The ladder(s) those cross-ladder members ARE described on, so the error can name the mismatch. */
      const foundOn = new Set<string>();
      let spent = 0;
      const selected = selector(p, wired);
      const members = bundle.members.map((m) => {
        if (!selected(m)) return m;
        let chosen = selectRepresentation(m, p);
        if (!chosen) {
          if (unroutableReason(m, p) === "cross-ladder") {
            crossLadder.push(m.id);
            for (const r of m.representations)
              foundOn.add(ladderNameOf(r.level) ?? `unknown ("${r.level}")`);
          } else {
            noRung.push(m.id);
          }
          return m;
        }
        if (p.budget !== undefined) {
          const cost = chosen.cost ?? 0;
          if (spent + cost > p.budget) {
            const coarser = coarserThan(m, chosen);
            if (coarser) chosen = coarser;
          }
          spent += chosen.cost ?? 0;
        }
        return { ...m, active: chosen };
      });
      if (crossLadder.length || noRung.length) {
        // A representation the graph asked for and the data does not have is a fact the author must see —
        // and WHICH of the two mistakes it is, because they have different fixes. Both clauses are
        // reported when both happened; the ladder mismatch leads, since it is the more fundamental error.
        const clauses: string[] = [];
        if (crossLadder.length) {
          const want = ladderNameOf(p.level);
          const have = [...foundOn].join(" / ");
          clauses.push(
            `LADDER MISMATCH: ${
              want
                ? `"${p.level}" is a rung on the ${want} scale ladder`
                : `"${p.level}" is not a rung on any known scale ladder`
            }, but ${nameList(crossLadder)} ${crossLadder.length === 1 ? "is" : "are"} described only on ` +
              `the ${have} ladder. Ladders are separate vocabularies, not one ordering — no asset at ` +
              `"${p.level}" can exist for ${crossLadder.length === 1 ? "it" : "them"}; ask for a level on ` +
              `the ${have} ladder, or route these members through their own resolution node.`,
          );
        }
        if (noRung.length) {
          clauses.push(
            `no ${p.kind ? `${p.kind} ` : ""}representation at${p.policy === "exact" ? "" : " or above"} ` +
              `"${p.level}" for: ${nameList(noRung)}`,
          );
        }
        throw new Error(clauses.join(" — also: "));
      }
      return { out: { members } satisfies Bundle };
    },
  });

  registry.register({
    type: "solver",
    category: "dynamics",
    inputs: [],
    variadic: [V.in, V.select, V.colliders, V.sources],
    outputs: [P.out],
    defaultInputs: () => ({ solver: "rigid" }) satisfies SolverParams,
    // NO `inputOptions.solver`. `inputOptions` renders a CLOSED dropdown, and `StageSolverKind` is a
    // deliberately OPEN union — a geo trial's stages are `impact`/`flow`/`game`, and a stage graph is not
    // a 3D-only structure. Enumerating the 12 named physics families here made the widget contradict the
    // type: a geo author could not type their own family in the dock at all, so the dock was strictly less
    // capable than the document format it edits. `registry.ts` states the widget must never offer a value
    // `evaluate` would reject; the converse — never REFUSE a value `evaluate` accepts — is the same rule,
    // and this field accepts every string. Without options the editor infers a free-text field from the
    // string value, which is exactly what an open union is. Nothing is lost to silence: a family with no
    // registered factory is reported by `StageRuntime` as declared-not-executing, so a typo shows up as a
    // named, visible skip rather than as a value the dock made unreachable.
    evaluate: (node, resolved) => {
      const p = paramsOf<SolverParams>(node, resolved);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      const selected = selector(p, wiredSelection(node, resolved));
      const members = bundle.members.map((m) =>
        selected(m)
          ? { ...m, governedBy: [...m.governedBy, { solver: p.solver, stage: node.id }] }
          : m,
      );
      return { out: { members } satisfies Bundle };
    },
  });

  registry.register({
    type: "couple",
    category: "dynamics",
    inputs: [P.coarse, P.fine],
    outputs: [
      { id: "coarse", name: "Coarse", type: BUNDLE },
      { id: "fine", name: "Fine", type: BUNDLE },
    ],
    // `combine: "estimate"` is the default a NEW node is created with in an editor, which is a different
    // thing from a default in the format: a pressure exchanged between a lumped chamber and a
    // centerline tree really is two rival estimates of one intensive property, so this is the correct
    // starting point for the node the palette offers. A document that means something else must say so,
    // and `CoupleParams.combine` is required precisely so it cannot be omitted.
    defaultInputs: () =>
      ({
        quantity: "pressure",
        combine: "estimate",
        // mmHg is the physiological convention and what app-human-body reads. A new node has to start
        // somewhere; what it must not do is start with no unit at all.
        unit: "mmHg",
        direction: "two-way",
      }) satisfies CoupleParams,
    inputOptions: {
      combine: [
        { value: "transfer", label: "transfer (add — power, force, flow)" },
        { value: "estimate", label: "estimate (fuse — pressure, temperature)" },
        { value: "residual", label: "residual (must agree — a fixed point)" },
        { value: "prescribe", label: "prescribe (exactly one — a command)" },
        { value: "compose", label: "compose (survival multiplies — fractions, attenuations)" },
      ],
      direction: [
        { value: "two-way", label: "two-way" },
        { value: "coarse-to-fine", label: "coarse → fine" },
        { value: "fine-to-coarse", label: "fine → coarse" },
      ],
    },
    evaluate: (_node, resolved) => ({
      coarse: mergeBundles(resolved.coarse),
      fine: mergeBundles(resolved.fine),
    }),
  });

  registry.register({
    type: "source",
    category: "dynamics",
    inputs: [],
    outputs: [{ id: "out", name: "Source", type: "source" as PortType }],
    defaultInputs: () => ({ kind: "heat", at: [0, 0, 0] }),
    evaluate: (node, resolved) => ({ out: { id: node.id, ...literals(node), ...resolved } }),
  });

  registry.register({
    type: "expr",
    category: "logic",
    inputs: [],
    variadic: [V.in, V.select, V.signals],
    outputs: [P.out, { id: "value", name: "Value", type: SIGNAL }],
    defaultInputs: () =>
      ({
        language: EXPR_LANGUAGE,
        scope: "graph",
        code: "{ }",
      }) satisfies CodeParams,
    inputOptions: {
      // A CLOSED dropdown with exactly one entry, on purpose. `inputOptions` is the promise that a widget
      // never offers a value `evaluate` would reject; here the set of acceptable values is genuinely one,
      // and saying so in the editor is better than a free-text field that invites "python" and then fails.
      language: [{ value: EXPR_LANGUAGE, label: "cagi-expr (sandbox-free, no host access)" }],
      scope: [
        { value: "graph", label: "once, over the whole bundle" },
        { value: "member", label: "once per member (writes quantities)" },
      ],
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<CodeParams>(node, resolved);
      requireExprLanguage(p.language, "expr");
      const what = `code node "${node.label ?? node.id}"`;
      const program = compile(p.code, what);
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      // ONE budget for the node, shared across every member it runs for. Per-member fuel would make a
      // node's cost scale with the scene, which is exactly the unbounded case the cap exists to prevent.
      const budget = createBudget();
      const base: ExprEnv = {
        ...bundleEnv(bundle),
        params: toExprData(p.constants ?? {}),
        signals: signalsEnv(valuesInto(node, "signals", resolved)),
      };

      if ((p.scope ?? "graph") !== "member") {
        const value = run(program, base, budget, what);
        return { out: bundle, value: { name: p.name ?? node.id, value } satisfies StageSignal };
      }

      const selected = selector(p, wiredSelection(node, resolved));
      const computed: Record<string, ExprData> = {};
      const members = bundle.members.map((m) => {
        if (!selected(m)) return m;
        const q = asQuantities(run(program, { ...base, member: memberEnv(m) }, budget, what), m.id);
        computed[m.id] = q;
        return { ...m, quantities: { ...(m.quantities ?? {}), ...q } };
      });
      return {
        out: { members } satisfies Bundle,
        value: { name: p.name ?? node.id, value: computed } satisfies StageSignal,
      };
    },
  });

  registry.register({
    type: "router",
    category: "logic",
    inputs: [],
    variadic: [V.in, V.signals],
    outputs: [P.out, { id: "gate", name: "Gate", type: GATE }],
    defaultInputs: () => ({ language: EXPR_LANGUAGE, cases: [] }) satisfies RouterParams,
    inputOptions: {
      language: [{ value: EXPR_LANGUAGE, label: "cagi-expr (sandbox-free, no host access)" }],
    },
    evaluate: (node, resolved) => {
      const p = paramsOf<RouterParams>(node, resolved);
      requireExprLanguage(p.language, "router");
      const bundle = mergeBundles(valuesInto(node, "in", resolved));
      const env: ExprEnv = {
        ...bundleEnv(bundle),
        params: toExprData(p.constants ?? {}),
        signals: signalsEnv(valuesInto(node, "signals", resolved)),
      };
      const budget = createBudget();
      const on = new Set<string>();
      const domain = new Set<string>();
      const cases = (p.cases ?? []).map((c) => {
        const label = c.label ?? c.when;
        const enable = c.enable ?? [];
        for (const id of enable) domain.add(id);
        const what = `router case "${label}"`;
        const matched = run(compile(c.when, what), env, budget, what);
        if (typeof matched !== "boolean") {
          throw new Error(
            `${what} must decide true or false, but produced ${JSON.stringify(matched)}`,
          );
        }
        if (matched) for (const id of enable) on.add(id);
        return { label, when: c.when, matched, enable };
      });
      // The router's DOMAIN is every node any case names. Within it, "not enabled" is "off"; outside it,
      // the router has no opinion at all — which is what lets two routers gate different subsystems of one
      // graph without either one silently switching off the other's nodes.
      const decision: RouteDecision = {
        node: node.id,
        on: [...on],
        off: [...domain].filter((id) => !on.has(id)),
        cases,
      };
      return { out: bundle, gate: decision };
    },
  });

  // ── The selector: which VALUE flows (as opposed to `router`, which decides what RUNS) ────────────

  registry.register({
    type: "choose",
    category: "logic",
    inputs: [],
    variadic: [V.options, V.signal],
    outputs: [P.out, { id: "gate", name: "Gate", type: GATE }],
    defaultInputs: () => ({ cases: [] }) satisfies ChooseParams,
    evaluate: (node, resolved) => {
      const p = paramsOf<ChooseParams>(node, resolved);
      const what = `choose node "${node.label ?? node.id}"`;
      const cases = p.cases ?? [];
      if (cases.length === 0) {
        throw new Error(
          `${what} declares no cases. A chooser is a list of named alternatives and the signal that names ` +
            `one of them; with no cases there is nothing for a signal to name.`,
        );
      }

      // Every case names a DISTINCT name and a DISTINCT branch. Two cases on one branch would be two
      // names for one thing, and the moment the signal picks one of them the other is a case that can
      // never be taken and can never be seen not to be taken.
      const byName = new Set<string>();
      const byNodeId = new Set<string>();
      for (const c of cases) {
        if (typeof c?.name !== "string" || !c.name)
          throw new Error(`${what}: every case must have a name`);
        if (byName.has(c.name)) throw new Error(`${what} declares the case "${c.name}" twice`);
        byName.add(c.name);
        if (typeof c.node !== "string" || !c.node) {
          throw new Error(`${what}: case "${c.name}" does not say which node supplies it`);
        }
        if (byNodeId.has(c.node)) {
          throw new Error(
            `${what}: cases "${c.name}" and an earlier one both read "${c.node}". Two names for one branch ` +
              `means one of them can never be observed to have been taken.`,
          );
        }
        byNodeId.add(c.node);
      }

      // Wires and cases must agree EXACTLY, in both directions. A case with no wire has nothing to
      // forward; a wire no case names is an alternative nothing can ever select, which is a branch the
      // author believes is reachable and is not.
      const wired = alignedInputs(node, resolved, "options");
      const arrived = new Map<string, unknown>();
      for (const w of wired) if (!arrived.has(w.binding.node)) arrived.set(w.binding.node, w.value);
      const missing = cases.filter((c) => !arrived.has(c.node));
      if (missing.length) {
        throw new Error(
          `${what}: ${nameList(missing.map((c) => `"${c.name}" reads "${c.node}"`))}, which is not wired ` +
            `into its Options. A case names the node that supplies it; the wire is what makes it real.`,
        );
      }
      const unclaimed = [...arrived.keys()].filter((id) => !byNodeId.has(id));
      if (unclaimed.length) {
        throw new Error(
          `${what}: ${nameList(unclaimed)} ${unclaimed.length === 1 ? "is" : "are"} wired in but named by no ` +
            `case, so nothing can ever select ${unclaimed.length === 1 ? "it" : "them"}. Give the branch a ` +
            `case, or disconnect it.`,
        );
      }

      const picked = readCaseSignal(valuesInto(node, "case", resolved), p.signal, cases, what);
      const chosen = cases.find((c) => c.name === picked);
      if (!chosen) {
        throw new Error(
          `${what} was told to take the case "${picked}", which it does not have. Its cases are: ` +
            `${nameList(cases.map((c) => c.name))}. A name that matches nothing is refused rather than ` +
            `resolved to the first branch — a chooser that silently substitutes an alternative runs the ` +
            `wrong physics and never says so.`,
        );
      }

      // A branch resolving to `undefined` is a branch whose node is switched off — which is different from
      // one that produced an empty bundle, and the distinction is why this reads the raw values instead of
      // merging. It is also the ordinary state on the SECOND pass: this node's own gate switched the
      // branches it passed over off, and they must not then be read as alternatives that disagree.
      const value = arrived.get(chosen.node);
      if (value === undefined) {
        throw new Error(
          `${what} chose the case "${picked}", but "${chosen.node}" is switched off, so the alternative it ` +
            `chose does not exist. Something upstream gated the branch this signal selects — the chooser ` +
            `will not quietly take a different one.`,
        );
      }
      const out = mergeBundles(value);

      // The cases must be ALTERNATIVES — the same things, described or governed differently. Different
      // member SETS mean the choice is also a population change, and this is the same distinction
      // `resolution` and `expand` are kept apart by: re-describing a scene and changing what is in it are
      // two questions, and one node answering both is a node whose output nothing can reason about. Route
      // "which objects exist" through gated producers and a `group`'s channels, where it is visible.
      const want = memberIds(out);
      for (const c of cases) {
        if (c.name === chosen.name) continue;
        const other = arrived.get(c.node);
        if (other === undefined) continue; // gated branch — see above.
        const have = memberIds(mergeBundles(other));
        if (have.length === want.length && have.every((id, i) => id === want[i])) continue;
        const extra = have.filter((id) => !want.includes(id));
        const absent = want.filter((id) => !have.includes(id));
        throw new Error(
          `${what}: the cases are not alternatives of one another. "${c.name}" carries ` +
            `${have.length} member(s) where "${chosen.name}" carries ${want.length}` +
            (extra.length ? ` — extra: ${nameList(extra)}` : "") +
            (absent.length ? ` — missing: ${nameList(absent)}` : "") +
            `. A chooser picks between DESCRIPTIONS of one scene; changing which things exist is an ` +
            `\`expand\`/\`aggregate\`, or a gated producer feeding a group.`,
        );
      }

      // The gate: the branches this choice did NOT take. Only the case ROOTS are named here — the nodes
      // that exist only to feed them are found by `gatedCone` in `routeGraph`, which is the one place that
      // holds the graph and can tell "only feeds a dead branch" from "also feeds something live".
      const decision: RouteDecision = {
        node: node.id,
        on: [chosen.node],
        off: cases.filter((c) => c.name !== chosen.name).map((c) => c.node),
        picked,
        cases: cases.map((c) => ({
          label: c.label ?? c.name,
          when: c.name,
          matched: c.name === chosen.name,
          enable: [c.node],
        })),
      };
      return { out, gate: decision };
    },
  });

  // ── Containment: a subgraph as one node, and the two boundary nodes that make it addressable ─────

  registry.register({
    type: "container",
    category: "structure",
    inputs: [],
    variadic: [V.in, V.signals],
    outputs: [P.out, P.signals, { id: "plan", name: "Plan", type: PLAN }],
    defaultInputs: () => ({ graph: emptyContainerGraph() }) satisfies ContainerParams,
    evaluate: (node, resolved, ctx) => {
      const p = paramsOf<ContainerParams>(node, resolved);
      const what = `container "${node.label ?? node.id}"`;
      const depth = (ctx.depth ?? 0) + 1;
      if (depth > MAX_CONTAINER_DEPTH) {
        throw new Error(
          `${what} is ${depth} container boundaries deep and the limit is ${MAX_CONTAINER_DEPTH}. Each ` +
            `level evaluates everything inside it, so nesting multiplies the work — this is refused rather ` +
            `than left to bog the editor down. Flatten a level, or lift the inner subsystem into its own ` +
            `container beside this one.`,
        );
      }
      const sub = p.graph;
      if (!sub || typeof sub !== "object" || !sub.nodes || typeof sub.nodes !== "object") {
        throw new Error(
          `${what} holds no subgraph — a container with no inside is a node that does nothing`,
        );
      }

      const outlets = Object.values(sub.nodes).filter((n) => n.type === "outlet");
      if (outlets.length !== 1) {
        throw new Error(
          outlets.length === 0
            ? `${what} has no outlet, so nothing leaves it and the scene entering it disappears. Add an ` +
                `outlet node — it is the container's own \`out\` port, seen from the inside. (An \`output\` ` +
                `node is a different thing: that one leaves the DOCUMENT.)`
            : `${what} has ${outlets.length} outlets (${nameList(outlets.map((n) => n.id))}) and one \`out\` ` +
                `port. Which one leaves is not something to guess at; merge them inside, or split the ` +
                `container in two.`,
        );
      }
      const outletId = outlets[0]!.id;

      // The clock this container's own clock is an offset FROM. A container inside another reads the
      // enclosing iteration's clock off the boundary it was handed, so absolute time composes through
      // every wall; one at the top of the document starts from {@link DOCUMENT_CLOCK}.
      const outerClock = ctx.boundary?.clock ?? DOCUMENT_CLOCK;
      const loop = readLoopConfig(p, outlets[0]!, outerClock, what);
      // One fuel tank for every fold in this evaluation — created here iff this is the outermost one.
      const loopFuel = ctx.loopFuel ?? { iterations: 0 };
      const clockDt = loop ? loop.dt : outerClock.dt;

      let carried: StageBoundary = {
        in: mergeBundles(valuesInto(node, "in", resolved)),
        signals: signalList(valuesInto(node, "signals", resolved)),
        clock: { step: 0, time: outerClock.time, dt: clockDt },
      };
      let iterations = 0;
      let bundle = emptyBundle();
      let outSignals: StageSignal[] = [];
      let inner: StagePlan | undefined;
      let terminatedBy: LoopRun["terminatedBy"] = "once";

      for (;;) {
        loopFuel.iterations += 1;
        if (loopFuel.iterations > MAX_LOOP_ITERATIONS) {
          throw new Error(
            `${what} exhausted the ${MAX_LOOP_ITERATIONS}-iteration budget every temporal container in this ` +
              `document shares. The per-container ceiling is not the binding one here — nesting multiplies, ` +
              `so four levels of a thousand steps is a trillion evaluations with every level individually ` +
              `within its own limit. Lower a \`maxSteps\`, or make an inner loop terminate on a \`done\`.`,
          );
        }
        const subCtx: StageCtx = { ...ctx, depth, boundary: carried, loopFuel };
        // The same compile the document itself gets: inner routers and choosers decide first, then the
        // plan — and they decide AGAIN each iteration, against that iteration's boundary, so a router
        // reading the clock is allowed to change its mind at step 40.
        //
        // NO evaluation cache is threaded in — an `inlet` reads the boundary from ctx rather than from an
        // input, so its structural hash cannot see a boundary change and a cache would hand back the
        // previous ITERATION's bundle, which is the same bug the boundary always had and which a loop
        // would hit on every step rather than once. The OUTER memo (this node's params hash, which
        // includes this whole subgraph and its loop params) is what makes an untouched container free.
        const routed = routeGraph(sub, subCtx);
        const evaluated = evaluateGraph<StageCtx>(routed.graph, STAGE_REGISTRY, subCtx);
        inner = compilePlan(routed.graph, evaluated, routed.decisions, routed.errors);
        const failed = Object.entries(inner.errors);
        if (failed.length) {
          // A container that half-worked would contribute half a plan — some stages, silently missing the
          // ones downstream of the failure. The boundary is the right place to say so, and naming the
          // inner node is what keeps the message actionable now that the node is not visible from out
          // here. In a loop the ITERATION matters too: a graph that evaluates cleanly at step 0 and fails
          // at step 40 is a different bug from one that never worked.
          throw new Error(
            (iterations > 0 ? `on iteration ${iterations}, ` : "") +
              `${failed.length === 1 ? "" : `${failed.length} nodes failed inside; `}` +
              failed.map(([id, message]) => `"${id}": ${message}`).join(" — also: "),
          );
        }

        const outletNode = routed.graph.nodes[outletId]!;
        bundle = (evaluated.outputs[outletId]?.out as Bundle | undefined) ?? emptyBundle();
        outSignals = signalList(boundValues(outletNode, evaluated, "signals"));
        iterations += 1;

        if (!loop) break;
        const done = readDoneTest(outletNode, evaluated, what);
        if (done === true) {
          terminatedBy = "done";
          break;
        }
        if (iterations >= loop.maxSteps) {
          if (done === null) {
            // A fixed-count loop finishing its count is termination, not failure — this is the `substeps`
            // case, said in the graph.
            terminatedBy = "maxSteps";
            break;
          }
          throw new Error(
            `${what} ran its full ${loop.maxSteps} iteration(s) and its Done test never held. The document ` +
              `states a condition for this loop being finished and the condition is false, so the value it ` +
              `has is not the value it claims — handing it out anyway would report a non-converged state as ` +
              `a converged one. Raise \`maxSteps\` (up to ${MAX_LOOP_STEPS}), or fix the test; if the count ` +
              `IS the intent, delete the test and let \`maxSteps\` say so on its own.`,
          );
        }
        if (bundle.members.length > MAX_PRODUCED_MEMBERS) {
          throw new Error(
            `${what} is carrying ${bundle.members.length} members round its loop and the ceiling is ` +
              `${MAX_PRODUCED_MEMBERS}. A population operator inside a fold compounds — each iteration ` +
              `expands what the last one produced — so the bundle grows with the STEP COUNT rather than ` +
              `with the document. Narrow what the loop expands, or aggregate inside it.`,
          );
        }
        carried = {
          in: { members: bundle.members.map(foldMember) },
          signals: outSignals,
          clock: { step: iterations, time: outerClock.time + iterations * clockDt, dt: clockDt },
        };
      }

      // Stage ids on the way out are re-keyed to match the spliced plan, and ONLY the ones this subgraph
      // added: a member arriving already governed by an outer stage keeps that stage's id, because it is
      // an outer stage.
      const insideIds = new Set(Object.keys(sub.nodes));
      const members = bundle.members.map(foldMember).map((m) =>
        m.governedBy.some((g) => insideIds.has(g.stage))
          ? {
              ...m,
              governedBy: m.governedBy.map((g) =>
                insideIds.has(g.stage) ? { ...g, stage: `${node.id}/${g.stage}` } : g,
              ),
            }
          : m,
      );
      // The plan is the LAST iteration's — the stages are the same stages each time round, so splicing one
      // copy per iteration would multiply the document's stage list by its step count. What the iteration
      // count contributes instead is the RATE (see {@link scalePlanRate}), which is the one thing about a
      // fold the runtime can act on.
      const plan = prefixPlan(scalePlanRate(inner!, iterations), node.id);
      if (loop) {
        plan.loops.push({
          node: node.id,
          ...(node.label ? { label: node.label } : {}),
          iterations,
          maxSteps: loop.maxSteps,
          dt: clockDt,
          terminatedBy,
        });
      }
      return { out: { members } satisfies Bundle, signals: outSignals, plan };
    },
  });

  registry.register({
    type: "inlet",
    category: "structure",
    inputs: [],
    outputs: [P.out, P.signals, P.time],
    defaultInputs: () => ({}),
    evaluate: (_node, _resolved, ctx) => {
      if (!ctx.boundary) {
        throw new Error(
          `an inlet only means something INSIDE a container — it republishes what arrived at the ` +
            `container's ports, and out here there is no container and nothing arrived. Put it inside one, ` +
            `or use a \`group\`/\`produce\` node if this is where the scene actually starts.`,
        );
      }
      return {
        out: ctx.boundary.in,
        signals: ctx.boundary.signals,
        // The clock, as an ordinary signal — so an inner expression reads `signals.time.step` with no
        // stage-specific builtin, and a `code` node comparing it IS the max-steps rule written out.
        time: {
          name: LOOP_CLOCK_SIGNAL,
          value: toExprData(ctx.boundary.clock),
        } satisfies StageSignal,
      };
    },
  });

  registry.register({
    type: "outlet",
    category: "structure",
    inputs: [P.done],
    variadic: [V.in, V.signals],
    outputs: [P.out],
    defaultInputs: () => ({}),
    // A pass-through with a MEANING: the container reads this node's bundle as its own output, and — in a
    // temporal container — as the next iteration's input. Exactly one per container; see the container's
    // own `evaluate`, which also reads this node's `signals` and `done` BINDINGS directly rather than
    // through output ports of its own. That is deliberate: `done` is a question the loop asks about the
    // iteration, not a value the iteration publishes onward, and giving it an output port would invite a
    // wire past the exit.
    evaluate: (node, resolved) => ({ out: mergeBundles(valuesInto(node, "in", resolved)) }),
  });

  registry.register({
    type: "output",
    category: "output",
    inputs: [],
    variadic: [V.in],
    outputs: [],
    defaultInputs: () => ({ role: "viewport" }) satisfies OutputParams,
    inputOptions: {
      role: [
        { value: "viewport", label: "viewport (rendered live)" },
        { value: "export", label: "export (written by an exporter)" },
        { value: "reference", label: "reference (consumed by other files)" },
      ],
    },
    evaluate: (node, resolved) => ({ in: mergeBundles(valuesInto(node, "in", resolved)) }),
  });

  // The loop invariant, checked at the one moment it can still be checked cheaply: the boundary's four
  // sides must be four views of one value, or a temporal container is not a fold. Inside the builder
  // rather than beside it, so no caller can obtain an unchecked stage registry.
  assertBoundarySymmetry(registry);
  return registry;
}

/** Shared instance — the registry is stateless once built. */
export const STAGE_REGISTRY: OpRegistry<StageCtx> = createStageRegistry();

// ── The compiled plan: what the runtime actually executes ────────────────────────────────────────────

/** One solver invocation, with the exact member set and fidelity it operates on. */
export interface SolverStage {
  /** The `solver` node's id — the stable handle the runtime keys its solver instance by. */
  id: string;
  solver: StageSolverKind;
  /** The verb this stage asks for, when it asks for one. See {@link SolverParams.protocol}. */
  protocol?: StageProtocol;
  /** The ALGORITHM this stage asks for, when it asks. See {@link SolverParams.method}. */
  method?: string;
  label?: string;
  /** The scale every member of this stage was routed to. Mixed sets report `"mixed"`. */
  level: ScaleLevel | "mixed";
  /**
   * Members this stage governs, with the representation it sees them through and any per-member
   * quantities an upstream `code` node computed for them.
   */
  members: {
    id: string;
    representation: Representation;
    layer?: string;
    quantities?: Record<string, number>;
  }[];
  /** Members wired into `colliders` — present as obstacles, not integrated by this stage. */
  colliders: { id: string; representation: Representation }[];
  /** Emitters/boundary conditions wired into `sources`. See {@link StageSource}. */
  sources: StageSource[];
  params?: Record<string, unknown>;
  substeps?: number;
  /** Run once every `period` world steps, at `period × dt`. See {@link SolverParams.period}. */
  period?: number;
}

/** An exchange between two stages at different scales. */
export interface CouplingLink {
  id: string;
  quantity: string;
  /** How two simultaneous deliveries combine. See {@link CoupleParams.combine} — there is no default. */
  combine: CombineLaw;
  /** The unit the link carries. See {@link CoupleParams.unit} — a gain is not a unit conversion. */
  unit: string;
  direction: "coarse-to-fine" | "fine-to-coarse" | "two-way";
  gain: number;
  /**
   * Member ids present on BOTH sides — one thing with a description at each scale. The aorta as a
   * Windkessel chamber and the aorta as a centerline tree are the same aorta, so the exchange between
   * them needs no interpretation.
   */
  members: string[];
  /**
   * Pairs linked by LINEAGE rather than by identity: a coarse member and the parts it was expanded into,
   * or an aggregate and the members it was built from.
   *
   * Kept separate from {@link members} on purpose. Once a population operator runs, the fine side has
   * different ids from the coarse side — a firm is not a nation under another name — so the honest
   * statement is "these are related BECAUSE this node derived one from the other", which is a weaker and
   * differently-typed claim than "these are the same thing". Folding them into `members` would have
   * produced a list a runtime reads as identities and quietly exchange pressure between things that are
   * not the same thing. Only DIRECT derivations appear here (see {@link MemberLineage}).
   *
   * ABSENT rather than empty when the two sides are related by identity alone, so a reader (and a runtime)
   * can tell "no population operator sits between these stages" from "one does, and nothing lined up".
   */
  across?: { coarse: string; fine: string }[];
}

/** One member as a tap reports it. Shared by both of a tap's lists so they stay directly comparable. */
export interface TapMember {
  id: string;
  name?: string;
  layer?: string;
  representation: Representation;
  quantities?: Record<string, number>;
}

/** A terminal tap — what leaves the document. */
export interface OutputTap {
  id: string;
  role: "viewport" | "export" | "reference";
  label?: string;
  /** WHAT IS HERE, described — the bundle on {@link P.in}. Always present; a tap with no members is empty. */
  members: TapMember[];
  /**
   * THE DESCRIPTION THE SURFACE CONSUMES — the bundle on {@link P.materialized}, when that port is wired.
   *
   * Absent (not empty) when nothing feeds it, and the distinction is load-bearing: an empty list means a
   * materialize node produced nothing, which is a fault; absent means this tap never asked to be
   * materialized, which is every tap in every domain that renders from its own document today.
   *
   * A separate list rather than a flag on `members` because the two can legitimately differ in LENGTH —
   * a materialize node restricted by `layers`/`members` materializes a subset, and reporting that subset
   * as if it were the whole scene is the lie this pair of lists exists to prevent.
   */
  materialized?: TapMember[];
}

/**
 * What one temporal container actually DID, once — the fold's analogue of {@link RouteDecision}.
 *
 * A stage's rate is a product of the folds enclosing it ({@link scalePlanRate}), which means the number
 * that reaches the runtime carries no trace of where it came from: `substeps: 12` looks the same whether
 * an author wrote it, or a 3-step loop sits inside a 4-step one. That is exactly the shape of thing this
 * file reports rather than leaves to be inferred — a view reading this can say WHICH loop contributed
 * which factor, and `terminatedBy` says whether the count is a ceiling the loop reached or a condition it
 * met, which are different facts about how much to trust the result.
 */
export interface LoopRun {
  /** The `container` node's id. */
  node: string;
  label?: string;
  /** How many iterations it actually ran. This is the factor it contributed to its stages' rate. */
  iterations: number;
  /** The ceiling it was authored with. Equal to `iterations` exactly when the loop ran out of steps. */
  maxSteps: number;
  /** Seconds one iteration advanced — the `dt` its inner clock reported. */
  dt: number;
  /**
   * `"done"` — the authored termination test held, and `iterations` is when.
   * `"maxSteps"` — no test was wired; the fixed count IS the statement (the `substeps` case, in the graph).
   * `"once"` — not a loop at all. Never appears here; a non-temporal container records no run.
   */
  terminatedBy: "done" | "maxSteps" | "once";
}

export interface StagePlan {
  /** Solver stages in EXECUTION order — the graph's topological order restricted to solver nodes. */
  stages: SolverStage[];
  couplings: CouplingLink[];
  outputs: OutputTap[];
  /** Per-node evaluation errors (unsatisfiable resolution, cycles, unknown types). Never thrown away. */
  errors: Record<string, string>;
  /**
   * What every `router` decided, and which case decided it. A stage absent from `stages` because a router
   * switched it off is not missing — it is a decision the document made, and this is where a view reads
   * the reason instead of guessing.
   */
  routing: RouteDecision[];
  /**
   * What every temporal container did — how many iterations, at what step, and why it stopped.
   *
   * Here for the same reason `routing` is: the fold's effect on the plan is a MULTIPLIED number on some
   * stages, and a number that has absorbed its own provenance cannot be audited. See {@link LoopRun}.
   */
  loops: LoopRun[];
}

function levelOf(members: { representation: Representation }[]): ScaleLevel | "mixed" {
  if (members.length === 0) return "organ";
  const first = members[0]!.representation.level;
  return members.every((m) => m.representation.level === first) ? first : "mixed";
}

/** A graph with every router's decision applied, plus the decisions themselves. */
export interface RoutedGraph {
  graph: OpGraph;
  decisions: RouteDecision[];
  /** Failures OF THE ROUTING ITSELF (a case that did not compile, a case naming a node that is not here). */
  errors: Record<string, string>;
}

/**
 * The node types that DECIDE what is switched off. Both publish a {@link RouteDecision} on a `gate` port,
 * and both are applied by {@link routeGraph} through the substrate's own `disabled` flag — there is one
 * muting mechanism, and these are the two ways of arriving at it. What differs is where the node set comes
 * from: a `router` NAMES it, a `choose` DERIVES it from the case it did not take.
 */
const GATING_TYPES: ReadonlySet<string> = new Set(["router", "choose"]);

/**
 * Apply every `router` and `choose` node's decision, returning the graph the rest of the pipeline evaluates.
 *
 * Deliberately ONE pass, not a fixpoint: they decide against the UNGATED graph, so no decision can be
 * influenced by another and the result cannot depend on the order they happen to be visited in. Errors from
 * that first pass are discarded — a branch about to be switched off must not report an unsatisfiable
 * resolution, because it is not running.
 *
 * The graph with no router and no chooser is returned UNTOUCHED and unevaluated, so nothing pays for a
 * feature it does not use.
 */
export function routeGraph(graph: OpGraph, ctx: StageCtx): RoutedGraph {
  const routers = Object.values(graph.nodes).filter(
    (n) => GATING_TYPES.has(n.type) && n.disabled !== true,
  );
  if (routers.length === 0) return { graph, decisions: [], errors: {} };

  const { outputs, errors } = evaluateGraph<StageCtx>(graph, STAGE_REGISTRY, ctx);
  const decisions: RouteDecision[] = [];
  const routeErrors: Record<string, string> = {};
  const gated = new Set<string>();

  for (const router of routers) {
    if (errors[router.id]) {
      // A router that cannot decide must not decide by default. Reporting the failure and gating NOTHING
      // leaves the graph as authored, which is the only state a reader can reason about.
      routeErrors[router.id] = errors[router.id]!;
      continue;
    }
    const decision0 = outputs[router.id]?.gate as RouteDecision | undefined;
    if (!decision0) continue;
    const unknown = [...decision0.on, ...decision0.off].filter((id) => !graph.nodes[id]);
    if (unknown.length) {
      routeErrors[router.id] =
        `this ${router.type} decides for node(s) that are not in this graph: ${nameList(unknown)} — ` +
        `a case naming a deleted node silently stops gating anything`;
    }
    // A router's `off` is the set it NAMED and that is the whole of its opinion. A chooser named only the
    // roots of the branches it passed over, and gating just those would leave the rest of each dead branch
    // running — a two-solver alternative would still contribute its first stage to the plan. `gatedCone`
    // widens the roots to everything that exists ONLY to feed them, which is the one part of the decision
    // that needs the graph and therefore cannot live in the node's own `evaluate`.
    const off =
      router.type === "choose"
        ? [...gatedCone(graph, decision0.off, router.id)]
        : decision0.off.filter((id) => !!graph.nodes[id]);
    const decision: RouteDecision = { ...decision0, off };
    for (const id of off) gated.add(id);
    decisions.push(decision);
  }
  // A deciding node may not switch itself (or another one) off: the decision would then depend on whether
  // it ran, which is a paradox rather than a routing.
  for (const router of routers) gated.delete(router.id);

  return { graph: applyGating(graph, gated), decisions, errors: routeErrors };
}

/**
 * Compile a stage graph into the ordered {@link StagePlan} the SimWorld runs.
 *
 * Routers decide first (see {@link routeGraph}), then execution order is the routed graph's own
 * topological order: chaining `solver` nodes IS how an author says "constraints settle before contact,
 * contact before flow". Nothing here steps a solver — this only decides who runs, on what, at which
 * fidelity, in what order.
 */
export function stagePlan(graph0: OpGraph, ctx: StageCtx): StagePlan {
  const routed = routeGraph(graph0, ctx);
  const evaluated = evaluateGraph<StageCtx>(routed.graph, STAGE_REGISTRY, ctx);
  return compilePlan(routed.graph, evaluated, routed.decisions, routed.errors);
}

/**
 * The second half of {@link stagePlan}: an already-routed, already-evaluated graph → the ordered plan.
 *
 * Split out because a `container` node has to do exactly this to its own subgraph, from inside its
 * `evaluate`, using the SAME evaluation it already ran to produce its outgoing bundle. Compiling the plan
 * separately would have meant evaluating every container twice more per compile and — worse — leaves open
 * the possibility of a plan that disagrees with the bundle it was supposedly derived from.
 */
function compilePlan(
  graph: OpGraph,
  evaluated: EvaluateResult,
  routing: RouteDecision[],
  routeErrors: Record<string, string>,
): StagePlan {
  const { outputs, errors, order } = evaluated;
  const plan: StagePlan = {
    stages: [],
    couplings: [],
    outputs: [],
    errors: { ...errors, ...routeErrors },
    routing: [...routing],
    loops: [],
  };

  const bundleOn = (nodeId: string, port: string): Bundle =>
    (outputs[nodeId]?.[port] as Bundle | undefined) ?? emptyBundle();

  /** Resolve a node's bundle input (its one wire or its channels) by reading its upstream nodes' evaluated outputs. */
  const inputBundle = (node: GraphNode, port: string): Bundle =>
    mergeBundles(wiresInto(node, port).map((b) => bundleOn(b.node, b.port)));

  for (const id of order) {
    const node = graph.nodes[id];
    if (!node || node.disabled) continue;
    switch (node.type) {
      case "solver": {
        const p = paramsOf<SolverParams>(node);
        const governed = bundleOn(id, "out").members.filter((m) =>
          m.governedBy.some((g) => g.stage === id),
        );
        const members = governed.map((m) => ({
          id: m.id,
          representation: m.active,
          ...(m.layer ? { layer: m.layer } : {}),
          ...(m.quantities && Object.keys(m.quantities).length ? { quantities: m.quantities } : {}),
        }));
        const colliders = inputBundle(node, "colliders").members.map((m) => ({
          id: m.id,
          representation: m.active,
        }));
        const sources = wiresInto(node, "sources")
          .map((b) => outputs[b.node]?.[b.port] as StageSource | undefined)
          .filter((s): s is StageSource => !!s);
        plan.stages.push({
          id,
          solver: p.solver,
          ...(node.label ? { label: node.label } : {}),
          level: levelOf(members),
          members,
          colliders,
          sources,
          ...(p.protocol ? { protocol: p.protocol } : {}),
          ...(p.method ? { method: p.method } : {}),
          ...(p.params ? { params: p.params } : {}),
          ...(p.substeps !== undefined ? { substeps: p.substeps } : {}),
          ...(p.period !== undefined ? { period: p.period } : {}),
        });
        break;
      }
      case "couple": {
        const p = paramsOf<CoupleParams>(node);
        // A couple links two SPECIFIC stages, so the exchange applies to the members BOTH of those
        // stages govern — not to everything riding the wire. Every bundle carries the whole scene, so
        // intersecting the bundles would say "couple all 117 structures", which is never true: the
        // exchange exists exactly where one thing has a description on both sides.
        const governedBy = (port: string): Map<string, ResolvedMember> => {
          const found = new Map<string, ResolvedMember>();
          for (const b of wiresInto(node, port)) {
            for (const m of bundleOn(b.node, b.port).members) {
              if (m.governedBy.some((g) => g.stage === b.node)) found.set(m.id, m);
            }
          }
          return found;
        };
        const coarse = governedBy("coarse");
        const fine = governedBy("fine");
        // A population operator between the two sides means the ids no longer line up, and that is the
        // point — the fine side genuinely contains different things. Lineage is the only correspondence
        // anyone actually stated, so it is the only one reported, and it is reported as its own kind.
        const across: { coarse: string; fine: string }[] = [];
        const link = (c: string, f: string): void => {
          if (!across.some((x) => x.coarse === c && x.fine === f))
            across.push({ coarse: c, fine: f });
        };
        for (const [id, m] of fine) {
          const parent = m.lineage?.parent;
          if (parent && coarse.has(parent)) link(parent, id);
        }
        for (const [id, m] of coarse) {
          for (const part of m.lineage?.parts ?? []) if (fine.has(part)) link(id, part);
        }
        across.sort((a, b) => a.coarse.localeCompare(b.coarse) || a.fine.localeCompare(b.fine));
        plan.couplings.push({
          id,
          quantity: p.quantity,
          combine: p.combine,
          unit: p.unit,
          direction: p.direction ?? "two-way",
          gain: p.gain ?? 1,
          members: [...fine.keys()].filter((m) => coarse.has(m)),
          ...(across.length ? { across } : {}),
        });
        break;
      }
      case "output": {
        const p = paramsOf<OutputParams>(node);
        const tapMember = (m: ResolvedMember): TapMember => ({
          id: m.id,
          ...(m.name ? { name: m.name } : {}),
          ...(m.layer ? { layer: m.layer } : {}),
          representation: m.active,
          ...(m.quantities && Object.keys(m.quantities).length ? { quantities: m.quantities } : {}),
        });
        // WIRED-ness, not emptiness, decides whether the second list exists. `wiresInto` reads the
        // node's own inputs, so a `materialized` port wired to a gated-off node still reports an EMPTY
        // materialization (a fault the author must see) rather than an absent one (a tap that never
        // asked). This is the same distinction `wiredSelection` draws for `select`, and for the same
        // reason: resolved values cannot tell an unconnected port from a silent one.
        const wantsMaterialized = wiresInto(node, "materialized").length > 0;
        plan.outputs.push({
          id,
          role: p.role ?? "viewport",
          ...(node.label ? { label: node.label } : {}),
          members: inputBundle(node, "in").members.map(tapMember),
          ...(wantsMaterialized
            ? { materialized: inputBundle(node, "materialized").members.map(tapMember) }
            : {}),
        });
        break;
      }
      case "container": {
        // A container's stages are SPLICED IN AT ITS OWN POSITION in the parent's topological order, which
        // is the only reading that keeps chaining meaningful: a container wired after the constraint stage
        // and before the contact stage runs between them, exactly as its box suggests. Its plan arrived on
        // the `plan` port already re-keyed under this node — see {@link prefixPlan}.
        const inner = outputs[id]?.plan as StagePlan | undefined;
        if (!inner) break;
        plan.stages.push(...inner.stages);
        plan.couplings.push(...inner.couplings);
        plan.outputs.push(...inner.outputs);
        plan.routing.push(...inner.routing);
        plan.loops.push(...inner.loops);
        Object.assign(plan.errors, inner.errors);
        break;
      }
      default:
        break;
    }
  }
  return plan;
}

// ── Authoring helpers — build a stage graph without hand-writing node records ────────────────────────

let seq = 0;
function stageId(type: string): string {
  seq += 1;
  return `${type}_${seq.toString(36)}`;
}

/** Reset the deterministic id counter. Tests call this so ids are stable across runs. */
export function resetStageIds(): void {
  seq = 0;
}

/** Wires as a stage builder states them: one upstream, or a list (which a channel set takes as channels). */
export type StageWires = Record<string, PortBinding | readonly PortBinding[] | null | undefined>;

/**
 * A port map from builder wires. A list into a channel set ({@link V}) becomes its channels `port.1…N`;
 * a single port takes at most one wire — a list of two into one is refused, never silently cut.
 */
export function stageInputs(wires: StageWires): GraphNode["inputs"] {
  const out: GraphNode["inputs"] = {};
  const setIds = new Set(Object.values(V).map((v) => v.id));
  for (const [port, w] of Object.entries(wires)) {
    if (!w) continue;
    const list: readonly PortBinding[] = Array.isArray(w) ? w : [w as PortBinding];
    if (setIds.has(port)) {
      list.forEach((b, i) => (out[variadicPortId(port, i + 1)] = wire(b.node, b.port)));
    } else if (list.length > 1) {
      throw new Error(`port "${port}" holds one wire; ${list.length} were given`);
    } else if (list[0]) out[port] = wire(list[0].node, list[0].port);
  }
  return out;
}

function node(
  type: string,
  params: Record<string, unknown>,
  wires: StageWires = {},
  label?: string,
  id = stageId(type),
): GraphNode {
  return { id, type, inputs: { ...params, ...stageInputs(wires) }, ...(label ? { label } : {}) };
}

/** Bind a downstream input to one or more upstream node ids on their `out` port. */
export function from(...nodeIds: string[]): { node: string; port: string }[] {
  return nodeIds.map((n) => ({ node: n, port: "out" }));
}

/** Bind a `signals` input to the `value` port of each named `code` node. */
function signalsFrom(
  nodes: string[] | undefined,
): { signals: { node: string; port: string }[] } | object {
  return nodes ? { signals: nodes.map((n) => ({ node: n, port: "value" })) } : {};
}

export const stage = {
  group: (params: GroupParams, upstream: string[] = [], label?: string, id?: string): GraphNode =>
    node("group", params as Record<string, unknown>, { in: from(...upstream) }, label, id),
  produce: (
    params: ProduceParams,
    extra: { signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "produce",
      params as unknown as Record<string, unknown>,
      { ...signalsFrom(extra.signals) },
      label,
      id,
    ),
  /**
   * A `structure` node. `extra.signals` names the `code` nodes whose published values it may read —
   * including the one carrying its text, when `params.from` is set rather than `params.text`.
   */
  structure: (
    params: StructureParams,
    extra: { signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "structure",
      params as unknown as Record<string, unknown>,
      { ...signalsFrom(extra.signals) },
      label,
      id,
    ),
  expand: (
    params: ExpandParams,
    upstream: string[],
    extra: { select?: string[]; signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "expand",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.select ? { select: from(...extra.select) } : {}),
        ...signalsFrom(extra.signals),
      },
      label,
      id,
    ),
  aggregate: (
    params: AggregateParams,
    upstream: string[],
    extra: { select?: string[]; signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "aggregate",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.select ? { select: from(...extra.select) } : {}),
        ...signalsFrom(extra.signals),
      },
      label,
      id,
    ),
  materialize: (
    params: MaterializeParams,
    upstream: string[],
    label?: string,
    id?: string,
    extra: { select?: string[] } = {},
  ): GraphNode =>
    node(
      "materialize",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.select ? { select: from(...extra.select) } : {}),
      },
      label,
      id,
    ),
  resolution: (
    params: ResolutionParams,
    upstream: string[],
    label?: string,
    id?: string,
    extra: { select?: string[] } = {},
  ): GraphNode =>
    node(
      "resolution",
      params as unknown as Record<string, unknown>,
      { in: from(...upstream), ...(extra.select ? { select: from(...extra.select) } : {}) },
      label,
      id,
    ),
  solver: (
    params: SolverParams,
    upstream: string[],
    extra: { colliders?: string[]; sources?: string[]; select?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "solver",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.select ? { select: from(...extra.select) } : {}),
        ...(extra.colliders ? { colliders: from(...extra.colliders) } : {}),
        ...(extra.sources ? { sources: from(...extra.sources) } : {}),
      },
      label,
      id,
    ),
  expr: (
    params: CodeParams,
    upstream: string[],
    extra: { select?: string[]; signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "expr",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.select ? { select: from(...extra.select) } : {}),
        ...(extra.signals
          ? { signals: extra.signals.map((n) => ({ node: n, port: "value" })) }
          : {}),
      },
      label,
      id,
    ),
  router: (
    params: RouterParams,
    upstream: string[],
    extra: { signals?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "router",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.signals
          ? { signals: extra.signals.map((n) => ({ node: n, port: "value" })) }
          : {}),
      },
      label,
      id,
    ),
  choose: (
    params: ChooseParams,
    extra: { signal?: string[] } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "choose",
      params as unknown as Record<string, unknown>,
      {
        // The Options wiring is DERIVED from the cases, not passed separately: the case names the node and
        // the wire carries it, and an authoring helper that let those two disagree would be handing the
        // author the one mistake `evaluate` exists to catch.
        options: from(...(params.cases ?? []).map((c) => c.node)),
        ...(extra.signal ? { case: extra.signal.map((n) => ({ node: n, port: "value" })) } : {}),
      },
      label,
      id,
    ),
  /**
   * A container. Give it `maxSteps` in `extra` and it is a TEMPORAL container — the fold.
   *
   * `maxSteps`/`dt` ride in `extra` beside the wiring rather than in a params argument of their own so
   * that every existing call site — `stage.container(inside, up, {}, label, id)` — keeps meaning exactly
   * what it meant, and so that "is this a loop?" is one key in one place.
   */
  container: (
    inside: GraphNode[],
    upstream: string[] = [],
    extra: { signals?: string[]; maxSteps?: number; dt?: number } = {},
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "container",
      {
        graph: stageGraph("sub", inside),
        ...(extra.maxSteps !== undefined ? { maxSteps: extra.maxSteps } : {}),
        ...(extra.dt !== undefined ? { dt: extra.dt } : {}),
      } satisfies ContainerParams as unknown as Record<string, unknown>,
      { in: from(...upstream), ...signalsFrom(extra.signals) },
      label,
      id,
    ),
  inlet: (label?: string, id?: string): GraphNode => node("inlet", {}, {}, label, id),
  /**
   * The container's exit. `extra.signals` is the other half of the loop-carried value (a `code` node's
   * `value` port), and `extra.done` is the termination test — a single node id, because channels of
   * termination tests has no reading a document can be held to (see {@link readDoneTest}).
   */
  outlet: (
    upstream: string[],
    label?: string,
    id?: string,
    extra: { signals?: string[]; done?: string } = {},
  ): GraphNode =>
    node(
      "outlet",
      {},
      {
        in: from(...upstream),
        ...(extra.signals
          ? { signals: extra.signals.map((n) => ({ node: n, port: "value" })) }
          : {}),
        ...(extra.done ? { done: [{ node: extra.done, port: "value" }] } : {}),
      },
      label,
      id,
    ),
  couple: (
    params: CoupleParams,
    coarse: string[],
    fine: string[],
    label?: string,
    id?: string,
  ): GraphNode =>
    node(
      "couple",
      params as unknown as Record<string, unknown>,
      { coarse: from(...coarse), fine: from(...fine) },
      label,
      id,
    ),
  /**
   * An emitter. `src` is the DOMAIN's own record — generic rather than {@link StageSource} so that a
   * caller's fuller type (3D's `DynamicsSource`, with its position and rate) is carried through
   * unwidened, instead of being narrowed to the two fields the substrate happens to read.
   */
  source: <S extends { kind: string }>(src: S, label?: string, id?: string): GraphNode =>
    node("source", src as unknown as Record<string, unknown>, {}, label, id),
  /**
   * An output TAP. `upstream` feeds {@link P.in} (what is here, described); `extra.materialized` feeds
   * {@link P.materialized} (the description the surface consumes, with bytes behind it).
   *
   * `extra` is last and optional so all fourteen existing single-port call sites keep working verbatim —
   * a tap that names no materialization is a tap that renders from whatever its consumer already had,
   * which is exactly what every domain but 3D does today.
   */
  output: (
    params: OutputParams,
    upstream: string[],
    label?: string,
    id?: string,
    extra: { materialized?: string[] } = {},
  ): GraphNode =>
    node(
      "output",
      params as unknown as Record<string, unknown>,
      {
        in: from(...upstream),
        ...(extra.materialized ? { materialized: from(...extra.materialized) } : {}),
      },
      label,
      id,
    ),
};

/**
 * Put a node in a display GROUP — the unit a dock collapses so a detailed graph stays readable.
 *
 * Group membership is `meta`, which the substrate round-trips and never interprets, because it must have
 * NO effect on evaluation: collapsing the circulatory cluster is a way of looking at the document, not a
 * way of changing it. `./routing.ts` turns the annotation into a folded graph on demand.
 */
export function inGroup<T extends GraphNode>(node: T, group: string): T {
  node.meta = { ...node.meta, group };
  return node;
}

/** Assemble nodes into an `OpGraph`, laying them out left→right by dependency depth for the node dock. */
export function stageGraph(
  id: string,
  nodes: GraphNode[],
  meta?: Record<string, unknown>,
): OpGraph {
  const map: Record<string, GraphNode> = {};
  for (const n of nodes) map[n.id] = n;
  // Depth = longest path from a root; drives meta.x so the dock reads source → sink.
  const depth = new Map<string, number>();
  const depthOf = (nid: string, seen = new Set<string>()): number => {
    if (depth.has(nid)) return depth.get(nid)!;
    if (seen.has(nid)) return 0; // cycle — evaluateGraph reports it; layout must not hang.
    seen.add(nid);
    const n = map[nid];
    let d = 0;
    for (const up of upstreamIds(n))
      if (map[up]) d = Math.max(d, depthOf(up, seen) + 1);
    depth.set(nid, d);
    return d;
  };
  const lanes = new Map<number, number>();
  for (const n of nodes) {
    const d = depthOf(n.id);
    const lane = lanes.get(d) ?? 0;
    lanes.set(d, lane + 1);
    n.meta = { ...n.meta, x: d * 240, y: lane * 130 };
  }
  return {
    id,
    nodes: map,
    outputs: nodes.filter((n) => n.type === "output").map((n) => n.id),
    meta: { domain: "stage", ...meta },
  };
}

/** What one node is doing, in the terms a reader of the dock actually needs. */
export interface NodeSummary {
  /** How many members ride the widest bundle leaving this node. */
  members: number;
  /** `level·kind` → how many members are described that way here. THE answer to "what fidelity is this?". */
  representations: Record<string, number>;
  /** Members this node itself governs (solver nodes) — the stage's real subject, not the wire's traffic. */
  governed: number;
  /** True when a router switched this node off; `routing` on the plan says which case decided it. */
  disabled?: boolean;
  error?: string;
}

/**
 * Per node: how much rides the wire out of it, in what representations, what it governs, whether a router
 * switched it off, and any error it produced.
 *
 * A bundle wire carrying 117 structures looks identical to one carrying nothing, so the count has to be
 * legible — but a count alone is still lump-sum. The representation histogram is what turns "Blood flow ·
 * 22" into "22 members, all `organ·medial`", which is the difference between seeing a box and seeing how
 * the thing is actually being simulated. The error is here because an unsatisfiable `resolution` is
 * designed to fail loudly, and a failure only the tests can see is not loud.
 */
export function bundleSummary(graph0: OpGraph, ctx: StageCtx): Record<string, NodeSummary> {
  const graph = routeGraph(graph0, ctx).graph;
  const { outputs, errors } = evaluateGraph<StageCtx>(graph, STAGE_REGISTRY, ctx);
  const out: Record<string, NodeSummary> = {};
  for (const id of Object.keys(graph.nodes)) {
    const node = graph.nodes[id]!;
    const ports = outputs[id] ?? {};
    // A node's size is the largest bundle on any of its output ports (`couple` has two).
    let widest: Bundle | undefined;
    for (const value of Object.values(ports)) {
      const bundle = value as Bundle | undefined;
      if (!Array.isArray(bundle?.members)) continue;
      if (!widest || bundle.members.length > widest.members.length) widest = bundle;
    }
    // An output tap has no output port; its size is what reached its input.
    if (!widest && node.type === "output") {
      widest = mergeBundles(wiresInto(node, "in").map((b) => outputs[b.node]?.[b.port]));
    }
    const representations: Record<string, number> = {};
    let governed = 0;
    for (const m of widest?.members ?? []) {
      const key = `${m.active.level}·${m.active.kind}`;
      representations[key] = (representations[key] ?? 0) + 1;
      if (m.governedBy.some((g) => g.stage === id)) governed += 1;
    }
    out[id] = {
      members: widest?.members.length ?? 0,
      representations,
      governed,
      ...(node.disabled ? { disabled: true } : {}),
      ...(errors[id] ? { error: errors[id] } : {}),
    };
  }
  return out;
}

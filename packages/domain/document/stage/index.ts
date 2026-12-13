// @commandagi/document/stage — THE STAGE SUBSTRATE.
//
// The domain-neutral half of every editor's downstream story: what OBJECTS a document contains, how each
// is DESCRIBED (the scale ladders + representation kinds), which of them travel together (bundles), what
// GOVERNS them (solver stages, in an authored order), what is EXCHANGED between scales (couplings), and
// what finally LEAVES the document (output taps). See ./graph.ts for the model and the argument behind
// every node type, and ./routing.ts for the two graph rewrites (gating + hierarchy) it needs.
//
// It lives here, beside `../graph` (the universal op-graph it is built on), for the same reason that one
// does: Draw, Video, Music, EDA, 3D and the geo studio all compile through it, and none of them owns it.
// A domain supplies what only it can know — a {@link FeatureReader} for its own ids, a
// {@link StructureReader} for its own notations — through `StageCtx`.
//
// Not re-barrelled here (subpath only, exactly as `../resolvers` and `../sim/analysis` are):
//   ./expr                     the capability-free expression language `code`/`produce`/`router` nodes run
//   ./representation-resolver  the async seam that turns a routed `asset` key into bytes, and a routed
//                              `derived` marker into computed bytes (the `materialize` node's runtime half)
export * from "./graph.js";
export * from "./routing.js";

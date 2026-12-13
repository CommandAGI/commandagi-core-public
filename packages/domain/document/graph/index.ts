// @commandagi/document/graph — THE UNIVERSAL OP-GRAPH SUBSTRATE.
//
// The shared, domain-agnostic node-graph core that Draw (2D 3D), Video, and Music are structured
// around — and that 3D's feature graph + the dynamics solver graph are recognized instances of. Pure:
// no DOM, no kernel, no domain dependency. See ./GRAPH.md for the model, the evaluate/rebuild contract,
// the per-domain mapping table, and the domain-workstream ownership map.
export * from "./types.js";
// CONTENT HASHING — value identity without reference to address. What makes the evaluate memo
// content-addressed (shareable across graphs) instead of keyed on node ids.
export * from "./hash.js";
// INPUT SPECS — the typed declaration of an op's literal-holding inputs (`OpDef.inputSpec`).
export * from "./input-spec.js";
export * from "./variadic.js";
export * from "./registry.js";
export * from "./evaluate.js";
export * from "./mutate.js";
export * from "./inputs.js";
// DRIVEN FIELDS — an input's dot-path bindings into a setting inside an object-valued port (`spec.transpose`).
export * from "./drives.js";
export * from "./instance.js";
// CODE NODES — a part of the graph authored as a source file, run in the host's sandbox (docs/wave-h.md §3).
export * from "./code.js";
// DETERMINISTIC IDS — so a GENERATED document is byte-identical on every run, which is what makes a
// `--check` gate on a committed fixture mean anything.
export * from "./stableIds.js";

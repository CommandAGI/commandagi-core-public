// @commandagi/document — the shared foundation under every CommandAGI editor app.
//
// This barrel is the package's root export. It contains ONLY things an app depends
// on — never anything app-specific — so nothing here can cycle back through an app package:
//   graph/     the universal op-graph substrate (node graph + registry + dirty-rebuild eval)
//   package/   the document shape ({ format, kind, body }) a code file declares, and the files it names
//   editors    the editor SHELL registry (id → label, icon, modes) — pure data, no engine code
//   references cross-file reference / project-resolution types
// The FILE TAXONOMY is not here — it lives in `@commandagi/node-kinds`, below this package, so
// that `AppDef.opens` can name a `NodeType`. See that file's header for why it moved.
// GRAPHICS IS NOT HERE. Colour, the raster surface and the PNG codec used to live in this package,
// beside the graph and the container, because Photo needed them and this is what Photo already
// imported. That is how a package everyone depends on becomes a junk drawer: they moved to
// `@commandagi/2d-core` in 2026-08, and nothing in this package may grow a second copy of them.
// See notes/decisions/2026-08-28-one-2d-graphics-substrate-below-every-authoring-app.md.
// Also exported by subpath (not re-barrelled here): ./resolvers, ./sim/analysis, ./audio/dsp.
export * from "./graph/index.js";
// TIME on the op-graph (docs/platform/TIME.md): the temporal port vocabulary, the universal reclock /
// align / hold / resample ops, and the numbered-ports-are-never-temporal invariant every domain is
// checked against. Built on the zero-dependency algebra in `@commandagi/time`.
export * from "./time/index.js";
export * from "./package/index.js";
// What a content index records for a document file (title, text, fields) — per kind, static.
export * from "./indexing.js";
// THE DOCUMENT — the live value an app opens: one shape `{ kind, title?, meta?, body }` (`kind` decides
// what `body` is) with ONE declaration contract, `toDocumentFiles()` / `Document.fromDocument()`. Names no
// address; a document built in memory is as complete as one loaded from a drive.
export * from "./document.js";
// AUTHORING — free functions returning composable handles, so a document is built in code the way it
// reads. Lazy by construction (the graph IS the document); `execute` forces a value on demand.
export * from "./authoring.js";
// WHERE a document's bytes live — read/write/resolve, injected. The seam that stops "a document" and
// "a Drive file" being the same idea (mirrors stage/representation-resolver's prefix-keyed registry).
export * from "./documentSource.js";
export * from "./editors.js";
export * from "./references.js";
export * from "./genmodels.js";

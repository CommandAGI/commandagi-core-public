// @commandagi/app-draw — the package root IS the authoring SDK.
//
// `import { rect, blur, drawing } from "@commandagi/app-draw"` is what a developer reaches for, so that is
// what the root exports. It used to re-export only `./types`, which are TYPES — zero runtime exports —
// so the root entry of a published package resolved to nothing importable. The install-and-import gate
// in `publish-packages.yml` caught it; a build cannot, because the barrel compiled perfectly.
//
// The finer-grained entries stay for consumers that want a piece: `./graph` (the op registry and
// evaluation), `./scene` (the ONE compiler from a Draw graph to a `Scene2D`), `./types`
// (geometry/paint primitives), `./stage-graph`. The React editor is `./ui` and is deliberately NOT
// published — this package is the engine.
//
// `./graphRender` is GONE. Draw had two renderers over one document (a pure software rasterizer whose
// text was a filled box, and a Canvas2D path with real glyphs), so the same drawing looked one way in
// the editor and another in the server eval that graded it. Draw now compiles to a `Scene2D` and every
// surface renders that through a `@commandagi/2d-core` backend that reports what it could not do.
export * from "./sdk.js";
export * from "./types.js";

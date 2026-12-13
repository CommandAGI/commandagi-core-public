// The PORTABLE half of Photo — no React, no DOM, importable by the api worker, the agent tools and any
// headless consumer. The editor surface is `./ui/PhotoEditor.tsx`, behind its own export path.
//
// Photo's compositor is GONE. It walked the layer stack itself — produce a layer's pixels, chain its
// filters, build its effective mask, composite with blend and opacity, recurse for groups, read the
// backdrop for an adjustment — and `app-paint` had the same walk with a brush where the adjustment
// was. `./plan.ts` compiles the document into a `CompositionPlan2D` instead, and
// `@commandagi/2d-core` executes it. What is Photo's stays Photo's: the layer vocabulary, adjustment
// layers, photographic filters, histograms, and the float working surface.
export * from "./types";
export * from "./surface";
export * from "./adjust";
export * from "./filters";
export * from "./operators";
export * from "./document";
export * from "./plan";

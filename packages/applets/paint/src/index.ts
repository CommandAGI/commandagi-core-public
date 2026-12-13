// THE PORTABLE HALF OF PAINT — no React, no DOM, importable by the api worker, the agent tools and any
// headless consumer (the eval Lambda, the browser editor). The editor surface is behind `./ui`.
//
// Paint's compositor is GONE. Its own header said what it was: "Same reason and same shape as Photo's
// `compose.ts` (read it first)" — two files implementing one stack machine because neither had a
// neutral composition program to compile into. `./plan.ts` compiles the document into a
// `CompositionPlan2D` and `@commandagi/2d-core` executes it. What stays Paint's is the thing that was
// ever Paint's: the brush.
export * from "./types";
export * from "./surface";
export * from "./brush";
export * from "./operators";
export * from "./document";
export * from "./registry";
export * from "./plan";


export type { Surface2D } from "@commandagi/2d-core/image";
export type { BlendMode } from "@commandagi/2d-core/color";

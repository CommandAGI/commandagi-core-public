// @commandagi/app-geoeconomics — the Geoeconomics studio's engine.
//
// Geo is one of the three STUDIO_KINDS (`@commandagi/core` studio.ts). Everything here is
// React-free, so the SAME code runs in the browser applet, in the api worker's agent runtime
// (routes/mcp/geo.ts runs the declared operations) and anywhere else that has to answer a question about
// a `.geo.tsx` without rendering one.
//
// It holds the domain (schemas, models, world, ingest, calibration, the project operations) and the simulation
// (solvers, the stage graph, projections, layers, scales, series, territory colouring).
//
// What stays in deployments/platform/cloudflare/web-app-worker is what is genuinely web-bound and says so by importing `@/…`: the zustand
// store, the Drive host (it builds a `/platform/v1/…` BFF URL), the StudioDefinition (presentation
// metadata, formatted through the web locale context), the client tool binding over the store, and
// the `"use client"` topojson loader.
//
// Engine in `packages/applets/<id>`, React in the route tree: docs/operations/REPO_LAYOUT.md, enforced by
// scripts/checks/check-app-layout.mjs.
export * from "./schemas";
export * from "./models";
export * from "./world";
export * from "./ingest";
export * from "./calibration";
export * from "./format";
export * from "./project-operations";
export * from "./formula";
export * from "./iso";
export * from "./layers";
export * from "./network";
export * from "./newProject";
export * from "./projection";
export * from "./rungs";
export * from "./scales";
export * from "./series";
export * from "./simulation";
export * from "./skybox";
export * from "./sources";
export * from "./flowNetwork";
export * from "./stageGraph";
export * from "./territoryColors";
export * from "./tectonics";
export * from "./seismic";
export * from "./weather";

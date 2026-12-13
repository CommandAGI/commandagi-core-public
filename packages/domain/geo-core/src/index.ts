/**
 * `@commandagi/geo-core` — the headless geo substrate.
 *
 * Read `README.md` before adding anything here. The three rules that decide whether a thing belongs:
 *
 *  1. **No renderer defines a domain type.** No Cesium, MapLibre, deck.gl or WebGL type appears in
 *     this package, transitively. `render.ts` declares a POLICY and a backend CONTRACT.
 *  2. **A position is a function of observations.** Nothing here stores "where a thing is" as a
 *     field; `track.ts` computes it and keeps every source's lineage while doing so.
 *  3. **Layers are projections.** A layer manifest names streams and a transform; it holds no
 *     coordinates and no cached values, so it is reproducible from its streams alone.
 *
 * Zero runtime dependencies, deliberately — a peer foundation beside `units`, `time`, `node-kinds`
 * and `graphics`, importable by a Worker, a renderer, an eval Lambda and a robot host alike.
 */

export * from "./wgs84.js";
export * from "./entity.js";
export * from "./source.js";
export * from "./stream.js";
export * from "./availability.js";
export * from "./crosswalk.js";
export * from "./observation.js";
export * from "./track.js";
export * from "./layer.js";
export * from "./scene.js";
export * from "./annotation.js";
export * from "./alert.js";
export * from "./view.js";
export * from "./render.js";
export * from "./market-geo.js";

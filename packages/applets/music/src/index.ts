// @commandagi/app-music — the op-graph MUSIC model + registry (a song's code, `.mus.tsx`, declares the graph).
//
// A music project is a projection of the universal op-graph: midiClip → instrument → [effect …] → track
// → master(mix). The registry gives those node types meaning + a pure `evaluate` that composes them into
// the render-tree (AudioSignal) the web engine turns into a real Web Audio graph. The DAW UI (track list,
// piano-roll, mixer, transport) in deployments/platform/cloudflare/web-app-worker is a VIEW over this graph; every gesture is a graph edit via
// ./project. See ./MUSIC.md and ../graph/GRAPH.md.
export * from "./types";
export * from "./registry";
export * from "./project";
export * from "./audio";
// The loudness meter is the sound kernel's (BS.1770; one implementation for the studio's strip and the render's master).
export { LoudnessMeter, kWeighting, measureLoudness, type Loudness, type LoudnessReading } from "@commandagi/audio-core/loudness";
// A song to the sound kernel's performance, its structure as a score, and what the structure expands to
// (docs/music.md § the song).
export { performanceOf, mediaOf, type PerformanceOptions } from "./performance";
export { scoreOf, mixOf, hasScore, isScoreNode, kernelEffect, type SongMix } from "./song-score";
export { expandSong, withoutExpansion, computedBy } from "./song-expansion";
// Re-export the substrate essentials the music domain (and its DAW UI) operates on, so consumers import
// them from one place — the music barrel — rather than reaching into ../graph directly.
export {
  evaluateGraph,
  prepareInstances,
  makeInstanceNode,
  instanceRef,
} from "@commandagi/document/graph";
export type {
  EvalCache,
  GraphNode,
  OpGraph,
  PortBinding,
  PackageRef,
  InstanceResolver,
  ResolvedInstance,
} from "@commandagi/document/graph";

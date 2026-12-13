// @commandagi/app-video — the video (NLE project) pure model barrel.
// The serializable domain model, project/track/clip helpers, keyframe evaluation, animation presets,
// .cube LUT parsing, and small math/format utils — everything the agent editor tools (and the web
// editor) need WITHOUT the WebGL/WebAudio/WebCodecs engine, the zustand store, or any DOM/Blob I/O
// (those stay in ./ui: engine/*, state/store, core/media, ui/*).
export * from "./types";
export * from "./project";
export * from "./keyframes";
export * from "./utils";
export * from "./clipAnim";
export * from "./cube";
// The video document as an op-graph: node model + registry + Project⇆graph adapter + evaluation. The graph is the
// canonical representation (a `.vid.tsx` declares it); the Project is a projection.
export * from "./graph";

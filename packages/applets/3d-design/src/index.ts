// @commandagi/app-3d-design — the 3D editor's own exports.
// The document model, ids, materials, sketch types, and pure (de)serialization — everything the
// agent editor tools (and the web editor) need WITHOUT the three/OCC kernel.
// The 3D ProjectResolver self-registers on import (so the agent loop + web editor share it).
export * from "./references";

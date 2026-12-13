// The Blender-style dataflow node editor — a self-contained React component driven ENTIRELY by a
// `NodeGraphBinding` (see `../types`). Knows nothing about OpGraph or agent plumbing; adapters map
// their substrate into the view model + binding, and this renders/edits it.
export { NodeGraphEditor } from "./NodeGraphEditor";
export { PreviewRender } from "./PreviewRender";
export { PreviewCard } from "./PreviewCard";

// Geometry + layout helpers (shared so adapters/tests can agree on socket positions).
export {
  NODE_WIDTH,
  HEADER_H,
  ROW_H,
  computeLayout,
  needsLayout,
  socketCenter,
  graphBounds,
  nodeHeight,
} from "./layout";

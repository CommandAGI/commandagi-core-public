// The node-graph editor — a Blender-style dataflow editor that projects any `NodeGraphBinding`.
// Renderer lives in ./editor, per-domain adapters in ./adapters. The host is a pane that shows a file as its node
// graph (packages/appkit/workbench/react/graph-dock.jsx): this module supplies only the editor.
export * from "./types";
export * from "./wirePreview";
// How a wire says what it carries (shape always, hue only in the opt-in view mode), and when a graph
// that is a PROJECTION of something else may be edited. Both pure + tested.
export * from "./wireStyle";
export * from "./graphEditability";
// How the add palette's hierarchy is DERIVED from what a node type already declares. Pure + tested.
export * from "./addMenuTree";
// The graph AFFORDANCE — "this thing has a node behind it" — and the channel it speaks over. Shared,
// never per-app: it renders iff a node id resolves in the graph it is handed (`GraphNodeButton`).
export { GraphNodeButton } from "./GraphNodeButton";
export {
  focusAppliesTo,
  getGraphFocus,
  graphNodeResolves,
  requestGraphFocus,
  subscribeGraphFocus,
  useGraphFocus,
  type GraphFocusRequest,
} from "./graphFocus";
export { NodeGraphEditor } from "./editor";
export { useActiveEditorGraphBinding, editorGraphBinding } from "./useActiveEditorGraphBinding";
export * from "./adapters";

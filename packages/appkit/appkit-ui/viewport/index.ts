/**
 * THE SPLIT VIEWPORT + the layer overlay — the two pieces of editor main-area chrome that every editor
 * with more than one view of its artifact should share rather than reinvent.
 *
 * See `PaneGrid.tsx` for the split's presentation rules and
 * `@commandagi/document/viewport/panes` for the model (which is framework-free, so a split can be
 * persisted, restored from a document, or driven by an agent tool).
 */
export { usePaneGrid, type PaneGrid as PaneGridApi } from "./usePaneGrid";
export { PaneGrid, PaneLayoutPicker, usePaneLayoutChoice, type PaneViewDef } from "./PaneGrid";
export { LayerOverlay, LayerToggle, type LayerGroup, type LayerItem } from "./LayerOverlay";
export {
  attachTrackpadGestures,
  useTrackpadGestures,
  type TrackpadCursor,
  type TrackpadGestureOptions,
} from "./trackpad";
export {
  PANE_LAYOUTS,
  cellCount,
  layoutSide,
  type PaneCell,
  type PaneGridState,
  type PaneLayout,
} from "@commandagi/document/viewport/panes";

/**
 * FocusFrame — the INJECTABLE editor-chrome seam.
 *
 * Every creative editor UI wears a "focus surface" shell (app header + left dock + right dock,
 * contributed to the app's Region engine). That concrete shell is CONFIDENTIAL — it
 * reaches into deployments/platform/cloudflare/web-app-worker's `@/components/{appHeader,regions/panels,workspaceTabs}` and the agent
 * sidebar — so it CANNOT live in a shareable/extractable editor app repo.
 *
 * To let editor UIs move into their own repos while still rendering that chrome, `FocusFrame` is an
 * injectable component (exactly like the confirm/toast/track host-registry in ./host.ts): editor UIs
 * import `FocusFrame` + its prop types FROM this kit, and the HOST (deployments/platform/cloudflare/web-app-worker's EditorHost) registers
 * the real implementation once at module load via {@link setFocusFrame}. Until a host injects, a
 * no-op fallback renders just the editor's children so a UI mounted outside the shell degrades
 * gracefully. The prop contract below references NO confidential `@/` modules.
 */

import type { ComponentType, ReactNode } from "react";
import type { DropMenuItem } from "@commandagi/ui";
import type { PanelControl } from "./regions/panelActions";
import type { EditorFile } from "./editorFileContext";
import type { ToolMode } from "./studio/creative/ToolStrip";

/** A single top-level left-dock tab an editor contributes to the shell sidebar. Plain UI shape. */
export type SidebarTab = {
  id: string;
  label: string;
  content: ReactNode;
  /** Optional glyph for the dock tab strip: a shell icon name (`film`, `image`…) in the workbench, else derived from the label. */
  icon?: ReactNode | string;
  /** The panel has something new or something to look at (a dot on its icon). */
  dot?: boolean;
};

export interface EditorTab {
  id: string;
  label: string;
  /** Optional — hide a tab without removing it from the list. */
  show?: boolean;
}

export interface FocusFrameProps {
  /** The opened file's name (shown in the app header). */
  fileName: string;
  /** A short kind label (e.g. "PCB", "3D") rendered as a small naked badge. */
  kind?: string;
  /** Exit the editor / return to wherever it was focused from. */
  onExit: () => void;

  /** When provided, the header file name becomes click-to-rename (with a pencil affordance). */
  onRename?: (name: string) => void | Promise<void>;
  /** Save. The shell shows a dot beside the file name while there is something to save (`saveState` "idle", or a
   *  document that is not a file yet); the dot and Ctrl+S save. Nothing shows when it is saved. */
  onSave?: () => void;
  /** "idle": unsaved changes; "saving": a save is running; "saved": the file has every edit. */
  saveState?: "idle" | "saving" | "saved";
  /** Disable the header Save (e.g. read-only / nothing to save). */
  canSave?: boolean;
  /**
   * Open the editor's file picker to insert a file (STEP, IGES, a mesh …), which the editor previews and inserts. A
   * frame that draws its own tools (VibeCAD's Insert tab) calls it; the editor's own header has its button.
   */
  onImport?: () => void;
  /** Editor-provided content for the LEFT of the header, after the file name (e.g. a workspace switcher). */
  headerExtra?: ReactNode;
  /**
   * Editor-provided controls for the RIGHT of the header, before info/More (an Animate toggle, a split
   * picker, undo/redo) — **as {@link PanelControl} descriptors**, the one control shape the app header
   * and every region strip already take (docs/architecture/platform/APPLET_SPEC.md §8).
   *
   * This was a `ReactNode`, and it was the single highest-leverage `ReactNode` left in the product: it
   * is the host contract nine editor packages mount through, so one prop pinned every editor's header
   * cluster to the opaque channel at once. Data instead means the shell decides overflow for an
   * editor's tools exactly as it does for everything else — a 3D editor's four controls on a phone shed
   * into the same menu as the graph's — and it means an agent can read what an open editor offers
   * without a screenshot.
   */
  headerActions?: PanelControl[];

  /** The editor's primary nav — app-styled underlined text tabs (in the header). */
  tabs?: EditorTab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;

  /** Optional in-flow tool row directly above the canvas (the eda tool band). */
  toolbar?: ReactNode;
  /**
   * THE TOOL STRIP — the modes a HANDS-ON editor offers (Draw, Paint, Photo, Decks, PDF, Video, 3D Design,
   * 3D Studio). A mode is what the pointer does; a tool IS a mode; exactly one is active; Select is the
   * default and its `toolbar` shows the whole catalog, every other mode's `toolbar` shows that mode's
   * items. So an editor passes the list here and a DIFFERENT `toolbar` per `activeMode`, exactly as 3D
   * swaps its object ribbon for its sketch ribbon.
   *
   * Data, not a node: the shell draws the strip (the creative kit's `ToolStrip`) at the start of the
   * pane's tool row, before `toolbar` — icon buttons in groups split by a hairline, a flyout of related
   * tools, a tooltip with the name and key — on every viewport (docs/regions.md § the tool strip). A pane
   * has no rail of its own: the canvas takes the pane's whole width. An agent reads the list without a
   * screenshot, and `?mode=<id>` is a URL. The editor binds the keys.
   *
   * NOT for view-shaped modes (Sheets' Grid / Pivot / Chart, the studio's Sequence / Clip / Audio):
   * those are {@link tabs}.
   */
  modes?: readonly ToolMode[];
  activeMode?: string;
  onModeChange?: (id: string) => void;
  /** Section id → its shown name: each group's accessible name (Select, Shapes, Draw …). */
  modeGroups?: Readonly<Record<string, string>>;
  /** After the strip's last group: the colour swatches (the kit's `ColorSwatches`, `FillStrokeSwatches`). */
  modeFoot?: ReactNode;
  /** Undo/redo. The shell shows them as two icons at the right of the pane's header, where every editor has them,
   *  and they shed into the pane's ⋯ menu when the header is narrow. The editor binds the keys. */
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;

  /** A single left-dock tab (the editor's left content — e.g. a schema browser). Rides the GLOBAL app
   *  sidebar as ONE tab (Menu | <leftLabel>) — the universal left-dock pattern the email client uses,
   *  so the app nav is always one tap away and every surface shares one left dock. For an editor
   *  with several distinct panels, prefer {@link leftPanels} so each becomes its own top-level tab. */
  left?: ReactNode;
  /** The tab label for the single `left` tab in the global sidebar (e.g. "Tables"). */
  leftLabel?: string;
  /** The shell icon of the single `left` tab (a name from the workbench's icon set); required with `left`. */
  leftIcon?: string;
  /** Several left panels, each a SEPARATE top-level sidebar tab (Menu | Layers | Tree | Media …) rather
   *  than sub-tabs nested under one. Takes precedence over `left`. */
  leftPanels?: SidebarTab[];
  /** The RHS tab content — goes into the app shell's RightDock (same RHS, new tabs). */
  right?: ReactNode;
  /** Optional tab strip for the RIGHT dock — rendered in the shell's dock header (NOT inside the panel
   *  body) when there are 2+ tabs. The `right` content should then render only the active tab's body.
   *  `icon` (a shell icon name: `sliders`, `layers`, `history` …) on the tabs makes the dock an icon rail at its outer
   *  edge, the label the tooltip and the active tab's title; `dot` marks a tab with something to look at. */
  rightTabs?: { id: string; label: string; icon?: string; dot?: boolean }[];
  rightActiveTab?: string;
  onRightTabChange?: (id: string) => void;
  /**
   * A strip docked to the foot of the MAIN CONTENT AREA, inside the editor's own pane: part of the picture (an
   * animation transport whose playhead is the moment the canvas shows, a sheet's tabs, a code file's problems). The
   * shell's regions are its left and right docks (docs/regions.md § an editor's foot): what an editor keeps under
   * its canvas is this dock, and what describes a selection is a right dock tab.
   */
  bottomDock?: ReactNode;
  /**
   * The status bar at the foot of the pane, under everything else (the creative kit's `StatusBar`: zoom, the page
   * navigator, the hint line, the document's facts).
   */
  status?: ReactNode;
  /** A tab of `leftPanels` to bring forward in the left dock when this value changes (and when the editor opens). */
  revealLeft?: string;
  /** A tab of `rightTabs` to bring forward in the right dock when this value changes (a clip was picked). */
  revealRight?: string;
  /** The canvas / main view (flex-1, between the left dock and the right dock). */
  children: ReactNode;

  /**
   * Toggle a details/info panel. When provided, the ⓘ icon appears in the header
   * cluster and toggles `info` into the RightDock (over `right` when both exist).
   */
  info?: ReactNode;

  /** Populates the three-dots More DropMenu (Download / Export / Save / …). */
  menu?: DropMenuItem[];

  /** The file to expose the Agents sidebar for, as a RightDock "Agent" tab. Usually inferred from the
   *  EditorFile context (set by EditorHost) — pass explicitly only for editors mounted outside it.
   *  `null` disables the Agents tab (e.g. a focused stream, which has no file). */
  agentFile?: EditorFile | null;

  /**
   * A CONTEXT BRIDGE for everything FocusFrame hoists into the app shell.
   *
   * Left and right panels, the header slot, and header controls are all contributed to the GLOBAL
   * shell (via the panel registry / header slots) and therefore RENDER OUTSIDE this editor's own React
   * providers. Any hoisted child that reads an editor-local context (3D's `useThreeDHost`, a store
   * provider…) would throw "must be used inside a …Provider", escape past the `(app)` error boundary,
   * and blank the whole app. `wrap` re-applies the editor's providers around every hoisted node, so the
   * context TRAVELS with the node to wherever the shell mounts it — declared ONCE per editor instead of
   * wrapping each panel by hand. Editors whose panels read no local context (Video/Draw/…) omit it.
   *
   * Pass a STABLE function (defined at module scope or memoized) — FocusFrame reads the latest via a ref
   * so an inline lambda won't churn panel registration, but a stable identity is clearer.
   */
  wrap?: (node: ReactNode) => ReactNode;
}

// ─── The injectable component ────────────────────────────────────────────────

let FocusFrameImpl: ComponentType<FocusFrameProps> | null = null;

/** Called ONCE by the host (EditorHost) at module scope to wire the real (confidential) chrome. */
export function setFocusFrame(C: ComponentType<FocusFrameProps>): void {
  FocusFrameImpl = C;
}

/** The seam editor UIs render. Delegates to the host-registered chrome; falls back to just the
 *  editor's children (a bare canvas) when no host has injected yet. */
export function FocusFrame(props: FocusFrameProps) {
  if (!FocusFrameImpl) return <>{props.children ?? null}</>;
  return <FocusFrameImpl {...props} />;
}

// ─── Injectable model-viewer loader ──────────────────────────────────────────
//
// The generic GLB/three.js viewer (deployments/platform/cloudflare/web-app-worker's ThreeDModelViewer) is heavy and CONFIDENTIAL-adjacent
// only in that it lives in deployments/platform/cloudflare/web-app-worker — but it's a plain three.js component, not shareable shell. Editor
// UIs (3D's ThreeDPreview) get it lazily via a registered LOADER so the heavy three.js chunk stays out
// of the server graph (the call site keeps `ssr:false`). The HOST (EditorHost) registers web's real
// loader once at module load; until then the fallback resolves to a no-op component.

/** Props the generic model viewer accepts (a subset — what editor previews pass). */
type ModelViewerProps = { url: string; name?: string; autoRotate?: boolean; className?: string };

let modelViewerLoader: (() => Promise<{ default: ComponentType<ModelViewerProps> }>) | null = null;

/** Called ONCE by the host (EditorHost) to register the lazy model-viewer import. */
export function setModelViewerLoader(
  l: () => Promise<{ default: ComponentType<ModelViewerProps> }>,
) {
  modelViewerLoader = l;
}

/** The loader editor UIs resolve (via `dynamic(() => getModelViewerLoader()(), { ssr: false })`).
 *  Falls back to a no-op component when no host has registered one. */
export function getModelViewerLoader() {
  return (
    modelViewerLoader ??
    (async () => ({ default: (() => null) as ComponentType<ModelViewerProps> }))
  );
}

export type { ModelViewerProps };

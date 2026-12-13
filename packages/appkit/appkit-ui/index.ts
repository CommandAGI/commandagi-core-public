/**
 * @commandagi/appkit-ui — the shared editor UI shell.
 *
 * The clean (0 `@/`) React surface every editor app UI imports: the mode/timeline/project-files/
 * library primitives, the editable-target helpers, the {@link EditorSurfaceProps}
 * host contract, the open-file context, the file-kind registry, and the injectable host-service
 * registry (confirm / prompt / toast / track / LoadingScreen). Editor UIs depend on this + @commandagi/ui
 * + @commandagi/document, never on deployments/platform/cloudflare/web-app-worker internals — so an app UI can later live in its own repo.
 */

// Injectable host services + the shared LoadingScreen.
export * from "./host";

// The editor translator (.old/docs/product/I18N.md §9 Phase 8). An editor package calls `defineMessages` once
// with its own catalogs and gets its `useTranslations`/`createTranslator` back from that call — which is
// what guarantees the catalog is registered before the first render, so the bare hooks are deliberately
// NOT re-exported here.
export {
  defineMessages,
  setHostWords,
  type MessagePack,
  type MessageTree,
  type MessageValues,
  type RichValues,
  type Translator,
} from "./i18n";

// The active-editor-graph channel — editors publish their live op-graph; the host mounts the node dock.
export * from "./editorGraph";

// The active-editor-deixis channel — editors resolve "what did the human circle?" into model targets.
export * from "./editorDeixis";
export * from "./editorAnnotations";
export * from "./editorPeers";
export { LoadingScreen } from "./LoadingScreen";

// Injectable editor-chrome seam (FocusFrame) + its prop contract.
export * from "./frame";

// Host contract + open-file context. The file TAXONOMY is not re-exported here any more — it lives in
// `@commandagi/node-kinds`, below this package, so consumers import it from there directly rather
// than through an editor-shell barrel that only ever forwarded it.
export * from "./contract";
export * from "./editorFileContext";

// Shared UI primitives + helpers (_shared).
export * from "./_shared/ModeSwitcher";
export * from "./_shared/CodeSourceBanners";
export { useReadOnly, type ReadOnly } from "./paneChrome";
export * from "./_shared/refusalWords";
export type { ToolMode } from "./studio/creative/ToolStrip";
export * from "./_shared/SelectionPalette";
export * from "./_shared/Ribbon";
// A one-shot operation's floating form (3D's ribbon operations, EDA's autoroute/fill/optimize).
export * from "./opPanel";
// The ONE animation bar (transport + time axis + unit formatting) every editor and studio mounts.
export * from "./_shared/transport";
export * from "./_shared/Timeline";
export * from "./_shared/ProjectFilesPanel";
export * from "./_shared/LoadingSquare";
export * from "./_shared/useEditorModes";
export * from "./_shared/editorLabels";
export * from "./_shared/isEditableTarget";
export * from "./_shared/useEditorSetting";

// Operations and tools, declared once: the op panel form, the tool options strip, the palette entries and the agent
// tools all come from one declaration (docs/operations-and-tools.md). The rest is in "./operations".
export {
  defineOperation,
  defineTool,
  operationAppTool,
  readOperationCall,
  SchemaForm,
  OperationPanelBody,
  ToolOptionsBar,
  useToolOptions,
  useDeclaredCommands,
  type Operation,
  type Tool,
  type AgentSurface,
  type PickSource,
  type PickContext,
  type OperationPanelState,
} from "./operations";

// The split viewport (1x1 / 2x2 / 3x3) + the in-viewport layer overlay, shared by every editor that
// has more than one way to look at its artifact. NOT the studio cohort grid (studio/grid.ts), which
// scrolls rather than divides — see the header of `packages/domain/document/viewport/panes.ts`.
export * from "./viewport";

// Parametric layer — the shared Parameters panel + "import with parameters" dialog.
export * from "./_shared/parameters";

// The shell's library in an editor's tab, and its drop target (docs/regions.md § the library).
export * from "./_shared/ShellLibrary";

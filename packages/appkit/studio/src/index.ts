/**
 * **Experiment studios** — the shared surface behind the six `STUDIO_KINDS` (Human Body, Chemistry,
 * Geo, Physics, Biology, Brain) and every live-simulation app after them
 * (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * A studio file is not an object; it is an EXPERIMENT holding TRIALS. Everything about that surface —
 * the two left tabs (Parameters · Data), the grid of live views with one toolbar over them, the three
 * right tabs, the bottom Compare pane — lives here. A domain supplies a {@link StudioDefinition} and
 * nothing else.
 *
 * It lived in `deployments/platform/cloudflare/web-app-worker/src/components/studio` while all six studios were web
 * routes; the day a studio had to run outside the web app (a workbench pane) it became this package. Each
 * studio's surface lives with its engine (`packages/applets/<studio>/src/ui`) and mounts through
 * {@link StudioShell}; the shell depends on no studio (templates are registered by each studio).
 */
export { StudioShell } from "./StudioShell";
export {
  registerStudioTemplates,
  studioTemplates,
  templateById,
  templatesFor,
} from "./studioTemplates";
export { TrialGrid } from "@commandagi/appkit-ui/studio/TrialGrid";
export { ParametersPanel } from "@commandagi/appkit-ui/studio/ParametersPanel";
export type { StudioParamScope } from "@commandagi/appkit-ui/studio/ParametersPanel";
export { ViewSettingsSheet } from "@commandagi/appkit-ui/studio/ViewSettingsSheet";
export { StagePanel } from "./StagePanel";
export type { StudioStageGraph } from "@commandagi/appkit-ui/studio/types";
export { resolvedSkybox } from "./scene";
export { DataPanel } from "@commandagi/appkit-ui/studio/DataPanel";
export {
  ComparePane,
  EntityDetails,
  ReadoutRows,
  TrialDetails,
} from "@commandagi/appkit-ui/studio/Panes";
export { DisplayGroups, ParamGroups } from "@commandagi/appkit-ui/studio/ParamControls";
export {
  displayOption,
  displayToggle,
  effectiveEnv,
  isLayerControl,
} from "@commandagi/appkit-ui/studio/types";
export type {
  StudioDefinition,
  StudioDisplayControl,
  StudioEnvCapability,
  TrialViewProps,
} from "@commandagi/appkit-ui/studio/types";
export {
  clearTileFields,
  displayControlFields,
  patchTileView,
  pruneTileViews,
  resolveTileView,
  setTileUsesDefault,
  tileDocument,
  tileHasOwnView,
  tileOverridesAny,
  tileOverridesField,
} from "@commandagi/appkit-ui/studio/tileView";
export type { StudioViewScope, TileViewPatch } from "@commandagi/appkit-ui/studio/tileView";
/**
 * The parameter cascade. A studio that runs its own solver loop over `doc.trials` must resolve the
 * trials first — the raw ones carry only what each trial states DIFFERENTLY from the experiment.
 */
export {
  clearTrialOverride,
  countTrialOverrides,
  experimentDefaults,
  hasTrialOverride,
  resolveDocumentParams,
  resolveTrialParams,
  setExperimentDefaults,
} from "@commandagi/appkit-ui/studio/paramScope";
export {
  STUDIO_TILE_ASPECT,
  studioGridLayout,
  studioGridStyle,
} from "@commandagi/appkit-ui/studio/grid";
export type { StudioGridLayout, StudioTileShape } from "@commandagi/appkit-ui/studio/grid";

// Per-domain adapters — each maps a graph substrate into the shared node-editor view model (`../types`).
// The generic `makeOpGraphBinding` (over the universal op-graph) is the heart; Draw / Music / demo are thin
// wrappers; the agent adapter projects the Model Fabric plumbing (a different substrate) into the same shape.

export {
  opGraphToView,
  makeOpGraphBinding,
  type OpGraphStore,
  type EvalOutputs,
  type MakeOpGraphBindingOptions,
} from "./opgraph";
// Nesting: reading a graph held in a node's params, and the pure transform that produces one.
export {
  graphAtPath,
  inferContainment,
  innerGraphOf,
  isGraphLike,
  mutateAtPath,
  wrapSelection,
  type NGBoundaryPort,
  type NGContainment,
  type WrapOptions,
} from "./containment";
export { syncCaseTables, wiredInto, type NGCaseTableSpec } from "./caseSync";
export { caseTablesForDomain, DOMAIN_CASE_TABLES } from "./domains";
export { useDrawBinding } from "./draw";
export { useMusicBinding } from "./music";
export {
  createDemoBinding,
  createNodeGraphBinding,
  createNodeGraphDocument,
  type DemoGenOptions,
  type DemoGraphLabels,
  type NodeGraphDocumentOptions,
} from "./demo";
// `useAgentPlumbingBinding` (the agent Model Fabric plumbing over the API worker) stays with the agent apps.

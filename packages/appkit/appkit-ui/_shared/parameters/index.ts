// Shared parametric UI — the editor-agnostic Parameters panel + the "import with parameters" dialog.
// Both render a document's numeric parameters (a graph's inputs, a 3D document's parameters) in portable
// Tailwind so 3D, Draw, Video, Music, EDA, … mount the identical components.
export { ParametersPanel, type PanelParameter } from "./ParametersPanel";
export { ParamImportDialog } from "./ParamImportDialog";

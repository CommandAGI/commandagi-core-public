import { ParametersPanel as SharedParametersPanel } from "@commandagi/appkit-ui/parameters/ParametersPanel";
import { useDocumentStore } from "../store/context";
import { HostCodeFailure } from "./HostCodeFailure";
import { Section } from "./Section";

/**
 * Edit the document's PARAMETERS — named numeric values that drive bound feature fields (see
 * ui/model/fieldPath.ts `applyParameters`). Editing a value reshapes the model (commitDoc → rebuild).
 * Parametric primitives inserted from the library carry their parameters here; a part with no parameters
 * hides the panel entirely.
 *
 * The markup is now the ONE editor-agnostic `ParametersPanel` from `@commandagi/appkit-ui`; this wrapper
 * only supplies the 3D store wiring (params in / value writes out). The shared panel returns null when the
 * param list is empty, so an unparametrized part shows nothing. Its rows are drawn in a `<Section>` of the
 * inspector, as every other section of the right dock is: the dock's inset, and its property grid
 * (`.threed-params`, editor.css § the inspector's rows), so a value field ends where the others do.
 *
 * A parameter may drive a host code part's program (`inputs.<name>`): a run of it that failed is said here, beside the
 * values it ran with.
 */
export function ParametersPanel() {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const setParameterValue = useStore((s) => s.setParameterValue);
  const params = Object.values(doc.parameters ?? {});
  return (
    <>
      <HostCodeFailure placement="panel" />
      <SharedParametersPanel
        params={params}
        onChange={setParameterValue}
        className="threed-params"
        frame={(heading, rows) => (
          <Section id="parameters" title={heading}>
            {rows}
          </Section>
        )}
      />
    </>
  );
}

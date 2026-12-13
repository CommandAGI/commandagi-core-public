import { PencilRuler, Download } from "lucide-react";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";

/**
 * The right dock's "Scene" section: the two scene-level actions (create a 2D drawing of the scene, export the 3D
 * model). Both open the unified ExportModal where the file format (and, for drawings, the view) is chosen.
 *
 * No list of the bodies here (owner, 2026-11-21: "why is this list even here? it takes up a lot of space"). The
 * feature tree lists and selects them, and the viewport's Bodies list (CadLayerOverlay) shows and hides them; a third
 * copy in the dock only pushed every section under it out of sight.
 */
export function ScenePanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.scenePanel");
  const rebuildResult = useStore((s) => s.rebuildResult);
  const openExportModal = useStore((s) => s.openExportModal);
  const requestNewSheet = useStore((s) => s.requestNewSheet);
  const bodies = rebuildResult?.bodies ?? [];

  return (
    <Section id="scene" title={t("sectionTitle")} defaultOpen={true}>
      <div className="threed-export-actions">
        <button
          type="button"
          disabled={bodies.length === 0}
          onClick={requestNewSheet}
        >
          <PencilRuler size={14} /> {t("createDrawingButton")}
        </button>
        <button
          type="button"
          disabled={bodies.length === 0}
          onClick={() => openExportModal("model", "scene")}
        >
          <Download size={14} /> {t("exportSceneButton")}
        </button>
      </div>

      {bodies.length === 0 && <div className="hintline">{t("noBodiesHint")}</div>}
    </Section>
  );
}

/**
 * THE WIRE TOOL's banner over the viewport (docs/formats.md § a 3D document's rods): which wire it lays (a row of the rods
 * tables along the search path: the library of wires), what to click next (the port it starts at, then the port it ends
 * at), and a cancel. The viewport shows every port while it is on.
 */
import { Cable } from "lucide-react";
import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";
import { ModeBanner } from "./ModeBanner";
import { useClothMaterials } from "./useSearchPathMaterials";

export function RodToolPrompt() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.rodTool");
  const tool = useStore((s) => s.rodTool);
  const setTool = useStore((s) => s.setRodTool);
  const docId = useStore((s) => s.doc.id);
  // The rods rows: those that state a rod (their layers or ribbon), along the search path and shipped.
  const rows = useClothMaterials(docId).filter((r) => (r as { layers?: string; ribbon?: string }).layers !== undefined || (r as { ribbon?: string }).ribbon !== undefined);
  if (!tool) return null;
  return (
    <div className="threed-rod-tool">
      <ModeBanner title={tool.from ? t("end", { port: tool.from }) : t("start")} icon={<Cable size={15} />} onCancel={() => setTool(null)} />
      <label className="threed-rod-tool-material">
        {t("material")}
        <select aria-label={t("material")} value={tool.material} onChange={(e) => setTool({ ...tool, material: e.target.value })}>
          {rows.length === 0 && <option value={tool.material}>{tool.material}</option>}
          {rows.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name ?? r.id}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

"use client";
import { appendBlenderDocument } from "../../io/blender";
import { useThreeDHost } from "./host";
import { useState } from "react";
import { Sheet, Button } from "@commandagi/ui";
import { fmtNumber } from "@commandagi/appkit-ui";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import type { ImportParsed } from "./importMesh";

/**
 * Import preview — shows WHAT is about to be imported (format, geometry stats) and lets the user configure
 * before committing: rename it, and for a faceless PLY / point set choose to bring it in as a point cloud
 * or triangulate it as a mesh. Mirrors the ExportModal so import and export both confirm through a modal
 * (a chance to catch a wrong file / pick the right representation). Mounted fresh per file (keyed in App),
 * so its local state seeds from `parsed`.
 */
export function ImportModal({ parsed, onClose }: { parsed: ImportParsed; onClose: () => void }) {
  const useStore = useDocumentStore();
  const { canEdit } = useThreeDHost();
  const [destinationId] = useState(useStore.getState().doc.id);
  const importGeometry = useStore((s) => s.importGeometry);
  const addMeshBody = useStore((s) => s.addMeshBody);
  const addPointCloud = useStore((s) => s.addPointCloud);
  const t = useTranslations("editors.3d-design.importModal");

  const stem = parsed.name.replace(/\.[^.]+$/, "") || parsed.name;
  const [name, setName] = useState(stem);
  const [asPoints, setAsPoints] = useState(parsed.kind === "mesh" && parsed.pointsCandidate);

  const commit = () => {
    if (!canEdit || useStore.getState().doc.id !== destinationId) return;
    if (parsed.kind === "document") {
      useStore.getState().setDoc((doc) => appendBlenderDocument(doc, parsed.document));
      onClose();
      return;
    }
    if (parsed.kind === "brep") {
      importGeometry(
        parsed.text,
        parsed.format,
        name || t("defaultBrepName", { format: parsed.format.toUpperCase() }),
      );
    } else if (parsed.kind === "mesh") {
      if (asPoints)
        addPointCloud({
          positions: parsed.mesh.positions,
          name: name || t("defaultPointCloudName"),
        });
      else
        addMeshBody({
          positions: parsed.mesh.positions,
          indices: parsed.mesh.indices,
          normals: parsed.mesh.normals,
          sourceUv: parsed.mesh.sourceUv,
          sourceMaterials: parsed.mesh.sourceMaterials,
          materialGroups: parsed.mesh.materialGroups,
          name: name || t("defaultMeshName"),
        });
    }
    onClose();
  };

  const unsupported = parsed.kind === "unsupported";
  const ext = unsupported ? parsed.ext : "";

  return (
    <Sheet closeLabel={t("close")} open onClose={onClose} title={t("title")} size="md">
      <div className="flex flex-col gap-5 px-1 pb-1">
        {unsupported ? (
          <div className="flex flex-col gap-2">
            <p className="text-text text-sm">
              {t.rich("unsupported.cantImport", {
                ext,
                strong: (chunks) => <span className="font-medium">{chunks}</span>,
              })}
            </p>
            <p className="text-muted text-sm">
              {parsed.message ?? t("unsupported.defaultMessage")}
            </p>
          </div>
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
                {t("sections.file")}
              </h3>
              <p className="text-text truncate text-sm">{parsed.name}</p>
              {parsed.kind === "document" ? (
                <p className="text-muted text-xs">
                  {t("nativeHint", { count: Object.keys(parsed.document.features).length })}
                </p>
              ) : parsed.kind === "brep" ? (
                <p className="text-muted text-xs">
                  {t("brepHint", { format: parsed.format.toUpperCase() })}
                </p>
              ) : (
                <p className="text-muted text-xs">
                  {t("meshHint", {
                    verts: fmtNumber(parsed.stats.verts, "integer"),
                    tris: fmtNumber(parsed.stats.tris, "integer"),
                    size: parsed.stats.size.map((n) => `${n}`).join(" × "),
                  })}
                </p>
              )}
            </section>

            {parsed.kind !== "document" && (
              <section className="flex flex-col gap-2">
                <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
                  {t("sections.name")}
                </h3>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="border-line bg-panel text-text focus:border-accent w-full rounded-xl border px-3 py-2 text-sm outline-none"
                />
              </section>
            )}
            {parsed.kind === "document" &&
              parsed.warnings.map((warning) => (
                <p key={warning} className="text-warn text-xs">
                  {warning}
                </p>
              ))}

            {parsed.kind === "mesh" && (
              <>
                {parsed.warnings.map((warning) => (
                  <p key={warning} className="text-warn text-xs">
                    {warning}
                  </p>
                ))}
                <section className="flex flex-col gap-2">
                  <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
                    {t("sections.importAs")}
                  </h3>
                  <label className="border-line hover:bg-panel-2 flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2">
                    <input
                      type="radio"
                      name="cad-import-as"
                      className="mt-0.5"
                      checked={!asPoints}
                      onChange={() => setAsPoints(false)}
                    />
                    <span className="min-w-0">
                      <span className="text-text-strong block text-sm font-medium">
                        {t("meshBody.label")}
                      </span>
                      <span className="text-muted block text-xs">{t("meshBody.hint")}</span>
                    </span>
                  </label>
                  <label className="border-line hover:bg-panel-2 flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2">
                    <input
                      type="radio"
                      name="cad-import-as"
                      className="mt-0.5"
                      checked={asPoints}
                      onChange={() => setAsPoints(true)}
                    />
                    <span className="min-w-0">
                      <span className="text-text-strong block text-sm font-medium">
                        {t("pointCloud.label", { recommended: parsed.pointsCandidate })}
                      </span>
                      <span className="text-muted block text-xs">
                        {t("pointCloud.hint", { pointsCandidate: parsed.pointsCandidate })}
                      </span>
                    </span>
                  </label>
                </section>
              </>
            )}
          </>
        )}

        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {unsupported ? t("close") : t("cancel")}
          </Button>
          {!unsupported && (
            <Button disabled={!canEdit} onClick={commit}>
              {t("importButton")}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

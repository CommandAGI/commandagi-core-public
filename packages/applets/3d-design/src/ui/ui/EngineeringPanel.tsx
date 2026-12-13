"use client";
import { useMemo } from "react";
import { LiveSchemaForm } from "@commandagi/appkit-ui/operations";
import { FieldRow } from "@commandagi/appkit-ui/studio/creative";
import { SHIPPED_MATERIALS, findMaterial, type PartEngineering } from "@commandagi/3d-core/engineering";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { ENGINEERING_LABELS, engineeringSchema } from "../../panel-forms";
import { effectiveBodyMeta } from "../model/body-meta";
import { type TableMaterial } from "../model/search-path";
import { useSearchPathMaterials } from "./useSearchPathMaterials";

/**
 * WHAT THE SELECTED PART IS (docs/engineering.md): its engineering data, one attribute of its `<body engineering>`.
 * The grade is a row of a materials table: the tables along the document's search path (nearest first, each its own
 * group named by its file), then the shipped one by family. It is shown with its density, its source and the table it
 * was read from, and the mass it gives; the other fields are the schema's, in one form. Each change is written into
 * the code when it is complete, as every inspector does.
 */
export function EngineeringPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.engineeringPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const selectedBody = useStore((s) => s.selectedBody);
  const setBodyMeta = useStore((s) => s.setBodyMeta);
  const schema = useMemo(engineeringSchema, []);
  const folderRows = useSearchPathMaterials(selectedBody);

  const meta = selectedBody ? effectiveBodyMeta(doc, rebuildResult)[selectedBody] : undefined;
  const eng: PartEngineering = meta?.engineering ?? {};
  const body = selectedBody ? rebuildResult?.bodies.find((b) => b.id === selectedBody) : undefined;
  const volume = useMemo(() => {
    if (!body || !rebuildResult) return undefined;
    try {
      return rebuildResult.occ.getVolume(body.shape);
    } catch {
      return undefined;
    }
  }, [body, rebuildResult]);

  if (!selectedBody)
    return (
      <Section id="engineering" title={t("title")}>
        <div className="hintline">{t("pickBody")}</div>
      </Section>
    );

  /**
   * One change of the engineering data: a field switched off is removed, and data with no field left is no attribute.
   * A field switched on is written empty, so the form shows it to be typed into.
   */
  const write = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...eng, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    setBodyMeta(selectedBody, { engineering: Object.keys(next).length ? (next as PartEngineering) : undefined });
  };
  const row = eng.material ? findMaterial(eng.material, folderRows) : null;
  // A grade a nearer table names hides the same id further on (the nearest row is the one a mass uses).
  const seen = new Set<string>();
  const nearest = <M extends { id: string }>(m: M) => !seen.has(m.id.toLowerCase()) && !!seen.add(m.id.toLowerCase());
  const folderGrades = folderRows.filter(nearest);
  const tableNames = [...new Set(folderGrades.map((m) => m.table))];
  const grades = SHIPPED_MATERIALS.filter(nearest);
  const families = [...new Set(grades.map((m) => m.family ?? ""))];
  const table = row && "table" in row ? (row as TableMaterial).table : null;
  const grams = row && volume !== undefined && !eng.mass ? (volume / 1000) * row.densityGCm3 : eng.mass?.grams;

  return (
    <Section id="engineering" title={t("title")}>
      <div className="threed-eng" data-engineering-for={selectedBody}>
        {/* The name a check, a fastener and a bill of materials give the part by. Written when the change ends. */}
        <FieldRow label={t("name")}>
          <input
            key={`${selectedBody}:${meta?.name ?? ""}`}
            aria-label={t("name")}
            defaultValue={meta?.name ?? ""}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== meta?.name) setBodyMeta(selectedBody, { name });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </FieldRow>
        <FieldRow label={t("material")}>
          <select
            aria-label={t("material")}
            value={eng.material ?? ""}
            onChange={(e) => write({ material: e.target.value || undefined })}
          >
            <option value="">{t("noMaterial")}</option>
            {/* A grade no table has is kept as the code names it. */}
            {eng.material && !row && <option value={eng.material}>{eng.material}</option>}
            {tableNames.map((name) => (
              <optgroup key={name} label={name} data-material-table={name}>
                {folderGrades
                  .filter((m) => m.table === name)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                      {m.name ? ` (${m.name})` : ""}
                    </option>
                  ))}
              </optgroup>
            ))}
            {families.map((family) => (
              <optgroup key={family} label={family}>
                {grades
                  .filter((m) => (m.family ?? "") === family)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                      {m.designationEn ? ` (${m.designationEn})` : ""}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </FieldRow>
        {eng.material && (
          <div className="hintline" data-material-row="">
            {row
              ? table
                ? t("materialRowFrom", { density: row.densityGCm3, source: row.source, table })
                : t("materialRow", { density: row.densityGCm3, source: row.source })
              : t("materialNotShipped", { id: eng.material })}
          </div>
        )}
        <div className="hintline" role="status" data-mass="">
          {grams !== undefined
            ? eng.mass
              ? t("massDeclared", { grams: Number(grams.toFixed(2)), source: eng.mass.source })
              : t("massFromDensity", { grams: Number(grams.toFixed(2)) })
            : t("massUnknown")}
        </div>
        <LiveSchemaForm
          key={`${selectedBody}:engineering`}
          schema={schema}
          value={eng as Record<string, unknown>}
          onCommit={write}
          labels={ENGINEERING_LABELS}
        />
      </div>
    </Section>
  );
}

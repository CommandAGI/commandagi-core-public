import { useState } from "react";
import { newId } from "@commandagi/3d-core/ids";
import { assertReferenceLegal } from "@commandagi/3d-core/feature-graph";
import type { Feature, MeshModifierFeature } from "@commandagi/3d-core/types";
import type { MeshModifierSpec } from "@commandagi/3d-core/mesh-modifiers";
import { useDocumentStore } from "../store/context";
import { useThreeDHost } from "./host";
import { useTranslations } from "../../messages";
import { LiveSchemaForm } from "@commandagi/appkit-ui/operations";
import { meshModifierParams } from "../../operations";

const KINDS = ["displace", "smooth", "subdivide", "solidify", "shrinkwrap"] as const;
function defaults(kind: MeshModifierSpec["kind"]): MeshModifierSpec {
  switch (kind) {
    case "displace":
      return { kind, distance: 1 };
    case "smooth":
      return { kind, iterations: 1, factor: 0.5, preserveBoundary: true };
    case "subdivide":
      return { kind, levels: 1 };
    case "solidify":
      return { kind, thickness: 1 };
    case "shrinkwrap":
      return { kind, offset: 0 };
  }
}

/** Edits native feature nodes. No parallel stack, baked replacement, or host I/O. */
export function MeshModifiersPanel({ feature }: { feature: Feature }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const { canEdit } = useThreeDHost();
  const doc = useStore((s) => s.doc);
  const [kind, setKind] = useState<MeshModifierSpec["kind"]>("displace");
  const [error, setError] = useState<string>();
  if (feature.type !== "meshBody" && feature.type !== "meshModifier") return null;
  const modifier = feature.type === "meshModifier" ? feature : undefined;
  const candidates = Object.values(doc.features).filter((candidate) => {
    if (candidate.type !== "meshBody" && candidate.type !== "meshModifier") return false;
    try {
      assertReferenceLegal(doc, feature.id, candidate.id);
      return true;
    } catch {
      return false;
    }
  });
  function update(patch: Partial<MeshModifierFeature>) {
    if (!canEdit) return;
    try {
      for (const id of [patch.input, patch.target])
        if (id) assertReferenceLegal(useStore.getState().doc, feature.id, id);
      useStore.getState().updateFeature(feature.id, patch);
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  // The modifier's own fields are its kind's in the schema (meshModifierParams): the kernel's bounds are the kernel's.
  const params = modifier ? meshModifierParams(modifier.modifier.kind) : null;
  return (
    <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
      <legend>{t("mesh.title")}</legend>
      {modifier && (
        <>
          <label className="field">
            <span>{t("mesh.input")}</span>
            <select
              value={modifier.input}
              onChange={(event) => update({ input: event.target.value })}
            >
              <option value="">{t("mesh.choose")}</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t("mesh.operator")}</span>
            <select
              value={modifier.modifier.kind}
              onChange={(event) =>
                update({ modifier: defaults(event.target.value as MeshModifierSpec["kind"]) })
              }
            >
              {KINDS.map((value) => (
                <option key={value} value={value}>
                  {t(`mesh.kinds.${value}`)}
                </option>
              ))}
            </select>
          </label>
          {modifier.modifier.kind === "shrinkwrap" && (
            <>
              <label className="field">
                <span>{t("mesh.target")}</span>
                <select
                  value={modifier.target ?? ""}
                  onChange={(event) => update({ target: event.target.value || undefined })}
                >
                  <option value="">{t("mesh.choose")}</option>
                  {candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {params && (
            <LiveSchemaForm
              key={`${modifier.id}:${modifier.modifier.kind}`}
              schema={params}
              value={Object.fromEntries(Object.entries(modifier.modifier).filter(([k]) => k !== "kind"))}
              onCommit={(patch) => update({ modifier: { ...modifier.modifier, ...patch } as MeshModifierSpec })}
              labels={{ root: "editors.3d-design", prefix: "editors.3d-design.operations.meshModifier", fields: "params" }}
              disabled={!canEdit}
            />
          )}
        </>
      )}
      <label className="field">
        <span>{t("mesh.next")}</span>
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as MeshModifierSpec["kind"])}
        >
          {KINDS.map((value) => (
            <option key={value} value={value}>
              {t(`mesh.kinds.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={() => {
          if (!canEdit) return;
          const id = newId("modifier");
          useStore.getState().addAndRebuild({
            id,
            name: t(`mesh.kinds.${kind}`),
            type: "meshModifier",
            input: feature.id,
            modifier: defaults(kind),
          });
          useStore.getState().selectFeature(id);
        }}
      >
        {t("mesh.add")}
      </button>
      <div className="hintline">{t("mesh.limits")}</div>
      {error && <div role="alert">{error}</div>}
    </fieldset>
  );
}

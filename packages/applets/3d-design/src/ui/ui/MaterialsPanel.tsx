// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import { useEffect, useState } from "react";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import {
  DEFAULT_MATERIAL,
  MATERIAL_PRESETS,
  type MaterialDef,
  type MaterialPreset,
} from "@commandagi/3d-core/materials";
import { useTranslations } from "../../messages";
import { resolveBodyMeta } from "@commandagi/3d-core/conductor";

const PRESET_KEYS: MaterialPreset[] = [
  "aluminum",
  "steel",
  "plastic",
  "brass",
  "copper",
  "chrome",
  "rubber",
  "custom",
];

function num(v: string): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function presetChipColor(preset: MaterialPreset, current: MaterialDef): string {
  if (preset === "custom") return current.color;
  return MATERIAL_PRESETS[preset].color;
}

export function MaterialsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.materialsPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);

  const bodies = rebuildResult?.bodies ?? [];

  const [bodyId, setBodyId] = useState<string | null>(bodies[0]?.id ?? null);

  // Keep the selected body valid as the model rebuilds.
  useEffect(() => {
    if (bodies.length === 0) {
      if (bodyId !== null) setBodyId(null);
      return;
    }
    if (bodyId === null || !bodies.some((b) => b.id === bodyId)) {
      setBodyId(bodies[0].id);
    }
  }, [bodies, bodyId]);

  if (bodies.length === 0) {
    return (
      <Section id="material" title={t("title")} defaultOpen={false}>
        <div className="hintline">{t("noBodiesHint")}</div>
      </Section>
    );
  }

  const activeId = bodyId && bodies.some((b) => b.id === bodyId) ? bodyId : bodies[0].id;
  // Same resolution as the mass readout: a conductor's copper comes from its feature's declaration,
  // and an explicit per-body override still wins.
  const activeMeta = resolveBodyMeta(
    doc,
    activeId,
    bodies.find((b) => b.id === activeId)?.featureIds ?? [],
  );
  // A body's material as its code declares it may name only some fields (a colour, a preset): the rest are the
  // default's, so every control has a value (Cam-002's parts crashed the panel on an undefined metalness).
  const material: MaterialDef = { ...DEFAULT_MATERIAL, ...Object.fromEntries(Object.entries(activeMeta?.material ?? {}).filter(([, v]) => v !== undefined)) };
  // A CONDUCTOR'S ELECTRICAL HALF, where its material is. `BodyMeta.electrical` is declared beside
  // `material` and had no reader outside a test — a field with no consumer is the same no-force shape
  // as a function with no caller, and this panel is already the place a body's material is answered.
  const electrical = activeMeta?.electrical;

  const applyPreset = (preset: MaterialPreset) =>
    useStore.getState().applyMaterialPreset(activeId, preset);

  const setMaterial = (patch: Partial<MaterialDef>) =>
    useStore.getState().setBodyMaterial(activeId, { ...material, preset: "custom", ...patch });

  return (
    <Section id="material" title={t("title")} defaultOpen={false}>
      <label className="field">
        <span>{t("fields.body")}</span>
        <select value={activeId} onChange={(e) => setBodyId(e.target.value)}>
          {bodies.map((b, i) => (
            <option key={b.id} value={b.id}>
              {resolveBodyMeta(doc, b.id, b.featureIds ?? [])?.name ?? t("defaultBodyName", { number: i + 1 })}
            </option>
          ))}
        </select>
      </label>

      <div className="row" style={{ flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
        {PRESET_KEYS.map((preset) => (
          <button
            key={preset}
            className={material.preset === preset ? "active" : undefined}
            onClick={() => applyPreset(preset)}
            title={t(`presets.${preset}`)}
            style={{ display: "flex", alignItems: "center", gap: 4 }}
          >
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: 2,
                border: "1px solid rgba(0,0,0,0.3)",
                background: presetChipColor(preset, material),
              }}
            />
            {t(`presets.${preset}`)}
          </button>
        ))}
      </div>

      <label className="field">
        <span>{t("fields.color")}</span>
        <input
          type="color"
          value={material.color}
          onChange={(e) => setMaterial({ color: e.target.value })}
        />
      </label>

      <label className="field">
        <span>{t("fields.metalness")}</span>
        <span className="row">
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={material.metalness}
            onChange={(e) => {
              const n = num(e.target.value);
              if (n !== null) setMaterial({ metalness: n });
            }}
          />
          <span className="hintline">{material.metalness.toFixed(2)}</span>
        </span>
      </label>

      <label className="field">
        <span>{t("fields.roughness")}</span>
        <span className="row">
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={material.roughness}
            onChange={(e) => {
              const n = num(e.target.value);
              if (n !== null) setMaterial({ roughness: n });
            }}
          />
          <span className="hintline">{material.roughness.toFixed(2)}</span>
        </span>
      </label>

      <label className="field">
        <span>{t("fields.envIntensity")}</span>
        <span className="row">
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={material.envIntensity}
            onChange={(e) => {
              const n = num(e.target.value);
              if (n !== null) setMaterial({ envIntensity: n });
            }}
          />
          <span className="hintline">{material.envIntensity.toFixed(2)}</span>
        </span>
      </label>

      {electrical ? (
        <>
          <div className="hintline" style={{ marginTop: 8 }}>
            {t("electrical.title")}
          </div>
          <label className="field">
            <span>{t("electrical.conductivity")}</span>
            <span className="hintline">{electrical.conductivitySPerM.toExponential(3)} S/m</span>
          </label>
          <label className="field">
            <span>{t("electrical.thickness")}</span>
            <span className="hintline">{electrical.finishedThicknessMm.toFixed(4)} mm</span>
          </label>
          <label className="field">
            <span>{t("electrical.dielectric")}</span>
            <span className="hintline">{electrical.dielectricEpsR.toFixed(2)}</span>
          </label>
          <div className="hintline">{t("electrical.hint")}</div>
        </>
      ) : null}
    </Section>
  );
}

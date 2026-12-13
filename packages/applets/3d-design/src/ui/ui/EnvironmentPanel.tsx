import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Section } from "./Section";
import { Vec3Field } from "./Vec3Field";
import { useDocumentStore } from "../store/context";
import {
  environmentForDocument,
  normalizeEnvironment,
  setEnvironmentSpeciesFraction,
  type EnvironmentSpecies,
  type ThreeDEnvironment,
} from "@commandagi/3d-core/environment";
import { useTranslations } from "../../messages";

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** General 3D atmosphere/world boundary-condition inspector. */
export function EnvironmentPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.environmentPanel");
  const doc = useStore((state) => state.doc);
  const environment = environmentForDocument(doc);
  const [speciesOpen, setSpeciesOpen] = useState(true);
  const [openSpecies, setOpenSpecies] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSpecies = (id: string) =>
    setOpenSpecies((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const commit = (patch: Partial<ThreeDEnvironment>) => {
    const next = normalizeEnvironment({ ...environment, ...patch });
    useStore.getState().commitDoc({ ...doc, environment: next }, "environment");
  };

  const setVector = (key: "gravityMps2" | "bulkFlowMps", axis: number, value: string) => {
    const next = [...environment[key]] as [number, number, number];
    next[axis] = numberValue(value, next[axis] ?? 0);
    commit({ [key]: next });
  };

  const updateSpecies = (id: string, patch: Partial<EnvironmentSpecies>) =>
    commit({
      species: {
        ...environment.species,
        [id]: {
          ...environment.species[id],
          ...patch,
          name: patch.name ?? environment.species[id]?.name ?? id,
        },
      },
    });

  const removeSpecies = (id: string) => {
    const species = { ...environment.species };
    delete species[id];
    commit({ species });
  };

  const addSpecies = () => {
    let n = Object.keys(environment.species).length + 1;
    while (environment.species[`species-${n}`]) n++;
    const id = `species-${n}`;
    setSpeciesOpen(true);
    setOpenSpecies((open) => new Set(open).add(id));
    commit({
      species: {
        ...environment.species,
        [id]: { name: t("defaultSpeciesName", { number: n }), fraction: 0, molarMassKgPerMol: 0 },
      },
    });
  };

  return (
    <Section id="environment" title={t("sectionTitle")} defaultOpen={false}>
      <div className="hintline">{t("hint")}</div>

      <label className="field">
        <span>{t("fields.dryBulbTemperature")}</span>
        <input
          type="number"
          step={0.1}
          value={environment.dryBulbTemperatureK - 273.15}
          onChange={(event) =>
            commit({
              dryBulbTemperatureK:
                numberValue(event.target.value, environment.dryBulbTemperatureK - 273.15) + 273.15,
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.absolutePressure")}</span>
        <input
          type="number"
          min={0}
          step={0.1}
          value={environment.absolutePressurePa / 1000}
          onChange={(event) =>
            commit({
              absolutePressurePa:
                numberValue(event.target.value, environment.absolutePressurePa / 1000) * 1000,
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.relativeHumidity")}</span>
        <input
          type="number"
          min={0}
          max={100}
          step={1}
          value={environment.relativeHumidity * 100}
          onChange={(event) =>
            commit({
              relativeHumidity:
                numberValue(event.target.value, environment.relativeHumidity * 100) / 100,
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.meanRadiant")}</span>
        <input
          type="number"
          step={0.1}
          value={environment.radiativeTemperatureK - 273.15}
          onChange={(event) =>
            commit({
              radiativeTemperatureK:
                numberValue(event.target.value, environment.radiativeTemperatureK - 273.15) +
                273.15,
            })
          }
        />
      </label>

      <Vec3Field
        label={t("fields.gravity")}
        value={environment.gravityMps2}
        onChange={(axis, value) => setVector("gravityMps2", axis, value)}
      />
      <Vec3Field
        label={t("fields.bulkFlow")}
        value={environment.bulkFlowMps}
        onChange={(axis, value) => setVector("bulkFlowMps", axis, value)}
      />

      <label className="field">
        <span>{t("fields.turbulenceIntensity")}</span>
        <input
          type="number"
          min={0}
          step={0.01}
          value={environment.turbulenceIntensity}
          onChange={(event) =>
            commit({
              turbulenceIntensity: numberValue(event.target.value, environment.turbulenceIntensity),
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.turbulenceScale")}</span>
        <input
          type="number"
          min={0}
          step={0.01}
          value={environment.turbulenceLengthScaleM}
          onChange={(event) =>
            commit({
              turbulenceLengthScaleM: numberValue(
                event.target.value,
                environment.turbulenceLengthScaleM,
              ),
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.heatTransfer")}</span>
        <input
          type="number"
          min={0}
          step={0.1}
          value={environment.heatTransferCoefficientWPerM2K}
          onChange={(event) =>
            commit({
              heatTransferCoefficientWPerM2K: numberValue(
                event.target.value,
                environment.heatTransferCoefficientWPerM2K,
              ),
            })
          }
        />
      </label>
      <label className="field">
        <span>{t("fields.massTransfer")}</span>
        <input
          type="number"
          min={0}
          step={0.001}
          value={environment.massTransferCoefficientMPerS}
          onChange={(event) =>
            commit({
              massTransferCoefficientMPerS: numberValue(
                event.target.value,
                environment.massTransferCoefficientMPerS,
              ),
            })
          }
        />
      </label>

      {/* The species are a list of their own (owner, 2026-11-21): its head folds it and holds the add button beside
          its name; each species folds to its name, with its remove button beside it. */}
      <div className="threed-env-group">
        <button
          type="button"
          className="threed-env-toggle"
          aria-expanded={speciesOpen}
          onClick={() => setSpeciesOpen((o) => !o)}
        >
          <span className="section-caret" aria-hidden="true" />
          {t("speciesSectionTitle")}
        </button>
        <button type="button" className="threed-env-icon" title={t("addSpeciesButtonTitle")} aria-label={t("addSpeciesButtonTitle")} onClick={addSpecies}>
          <Plus size={14} />
        </button>
      </div>
      {speciesOpen &&
        Object.entries(environment.species).map(([id, species]) => (
          <div key={id} className="threed-env-species">
            <div className="threed-env-species-head">
              <button
                type="button"
                className="threed-env-toggle"
                aria-expanded={openSpecies.has(id)}
                aria-label={t("speciesDetailsTitle", { name: species.name })}
                title={t("speciesDetailsTitle", { name: species.name })}
                onClick={() => toggleSpecies(id)}
              >
                <span className="section-caret" aria-hidden="true" />
              </button>
              <input
                className="name"
                value={species.name}
                aria-label={t("speciesNameAriaLabel", { id })}
                onChange={(event) => updateSpecies(id, { name: event.target.value })}
              />
              <button
                type="button"
                className="threed-env-icon"
                title={t("removeSpeciesTitle", { name: species.name })}
                aria-label={t("removeSpeciesTitle", { name: species.name })}
                onClick={() => removeSpecies(id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {openSpecies.has(id) && (
              <>
                <label className="field">
                  <span>{t("speciesFields.moleFraction")}</span>
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.0001}
                    value={species.fraction ?? ""}
                    onChange={(event) => {
                      const next = setEnvironmentSpeciesFraction(
                        environment,
                        id,
                        numberValue(event.target.value, species.fraction ?? 0),
                      );
                      commit({ species: next.species });
                    }}
                  />
                </label>
                <label className="field">
                  <span>{t("speciesFields.concentration")}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.001}
                    value={species.concentrationMolPerM3 ?? ""}
                    onChange={(event) =>
                      updateSpecies(id, {
                        concentrationMolPerM3: numberValue(
                          event.target.value,
                          species.concentrationMolPerM3 ?? 0,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>{t("speciesFields.molarMass")}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.000001}
                    value={species.molarMassKgPerMol ?? ""}
                    onChange={(event) =>
                      updateSpecies(id, {
                        molarMassKgPerMol: numberValue(
                          event.target.value,
                          species.molarMassKgPerMol ?? 0,
                        ),
                      })
                    }
                  />
                </label>
              </>
            )}
          </div>
        ))}

      <div className="threed-dyn-simhead">{t("provenanceSectionTitle")}</div>
      <label className="field">
        <span>{t("provenanceFields.validation")}</span>
        <select
          value={environment.provenance.validation}
          onChange={(event) =>
            commit({
              provenance: {
                ...environment.provenance,
                validation: event.target.value as ThreeDEnvironment["provenance"]["validation"],
              },
            })
          }
        >
          <option value="unvalidated">{t("validationOptions.unvalidated")}</option>
          <option value="estimated">{t("validationOptions.estimated")}</option>
          <option value="measured">{t("validationOptions.measured")}</option>
          <option value="validated">{t("validationOptions.validated")}</option>
        </select>
      </label>
      <label className="field">
        <span>{t("provenanceFields.source")}</span>
        <input
          value={environment.provenance.source ?? ""}
          onChange={(event) =>
            commit({ provenance: { ...environment.provenance, source: event.target.value } })
          }
        />
      </label>
      <label className="field">
        <span>{t("provenanceFields.method")}</span>
        <input
          value={environment.provenance.method ?? ""}
          onChange={(event) =>
            commit({ provenance: { ...environment.provenance, method: event.target.value } })
          }
        />
      </label>
    </Section>
  );
}

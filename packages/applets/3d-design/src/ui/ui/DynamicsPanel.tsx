import { useState } from "react";
import { Trash2 } from "lucide-react";
import { captureSourceOf } from "@commandagi/geo-core/splats";
import { useDocumentStore } from "../store/context";
import { frameAt } from "@commandagi/geo-core/terrain-stream";
import { Section } from "./Section";
import type { DynamicsSolver, DynamicsSource, DynamicsActivation, PlacedCapture } from "@commandagi/3d-core/types";
import { SceneConstraintsPanel } from "./dynamics/SceneConstraintsPanel";
import { ConstraintsPanel } from "./dynamics/ConstraintsPanel";
import { JointsPanel } from "./dynamics/JointsPanel";
import { ClothPanel } from "./dynamics/ClothPanel";
import { OperationsPanel } from "./dynamics/OperationsPanel";
import {
  isPhysicsOn,
  sessionDynamics,
  activationOf,
  defaultSource,
  SOURCE_KIND_DEFAULTS,
} from "../store/dynamicsHelpers";
import { useTranslations } from "../../messages";
import { useReadOnly } from "@commandagi/appkit-ui/paneChrome";
import { effectiveBodyMeta } from "../model/body-meta";
import {
  DEFAULT_ENVIRONMENT,
  environmentForDocument,
  normalizeEnvironment,
} from "@commandagi/3d-core/environment";

/**
 * The canonical Studio "Dynamics" section — configure the SAME document to simulate. Dynamics is not a
 * separate scene: it's a set of solver NODES laid over the design's op graph. This panel toggles which
 * solver families are live (world-level), authors the emitters (sources) that inject matter/energy,
 * re-homes the assembly authoring under its Constraints node, and keeps the per-body bindings + Fixed
 * anchors. The engine (client preview + backend authority) reads exactly what you set here (doc.dynamics).
 */

// The per-type dynamics taxonomy — one 4-stop ACTIVATION slider each (off → during animation → during
// simulation → always on). Order matches the product's dynamics taxonomy (Assembly = constraint,
// Collision = rigid, Elasticity = soft, Chemistry = the reaction-diffusion field solver). Gravity + ground
// are world PARAMS (simple toggles), not solver families, so they live below the sliders. Labels/hints
// carry no baked-in English text — resolved at the render site via `t(`families.${f.id}.label`)` /
// `t(`families.${f.id}.hint`)`, the same dynamic-key pattern as SketchToolbar.tsx's TOOLS.
const DYN_FAMILIES: { id: DynamicsSolver }[] = [
  { id: "constraint" },
  { id: "rigid" },
  { id: "soft" },
  { id: "cloth" },
  { id: "rod" },
  { id: "fluid" },
  { id: "em" },
  // One slider per physics: a family that stood for several would switch them on together. `reaction`
  // is listed once; the scene Gray-Scott kernel belongs to it.
  { id: "thermal" },
  { id: "scalar-transport" },
  { id: "electroquasistatic" },
  { id: "reaction" },
  { id: "molecular" },
  { id: "particles" },
  { id: "optics" },
  { id: "pyro" },
  { id: "choreography" },
];

// The 4 slider stops, in order — the ladder off < during animation < during simulation < always on.
// "Always on" includes edit-time (the live loop runs continuously while you model). Resolved at the
// render site via `t(`activation.${l.value}.short|label|hint`)`.
const ACTIVATION_STOPS: { value: DynamicsActivation }[] = [
  { value: "off" },
  { value: "animation" },
  { value: "simulation" },
  { value: "always" },
];

// The per-body solver select (mesh bodies can pick a deformable family; solids are rigid + Fixed only).
// Resolved at the render site via `t(`bodySolvers.${s.id}`)`.
const BODY_SOLVERS: { id: DynamicsSolver }[] = [
  { id: "rigid" },
  { id: "soft" },
  { id: "cloth" },
  { id: "particles" },
  { id: "optics" },
  { id: "pyro" },
  { id: "choreography" },
];

// The emitter kinds you can drop into the world — each injects matter/energy a matching solver transports.
// Defaults (rate/radius) come from the shared helper so the picker + any programmatic add stay in lockstep.
// SOURCE_KIND_DEFAULTS lives in the translator-less ui/store/dynamicsHelpers.ts, so its own `label` field
// is ignored here — this file resolves display text on its own side via `sourceKinds.<kind>.*` below.
const SOURCE_KINDS = SOURCE_KIND_DEFAULTS;

function newSourceId(kind: string): string {
  const rnd =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `src-${kind}-${rnd}`;
}

export function DynamicsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.dynamicsPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const setDynamics = useStore((s) => s.setDynamics);
  const setBodyDynamics = useStore((s) => s.setBodyDynamics);
  const setPhysicsOn = useStore((s) => s.setPhysicsOn);
  const physicsSession = useStore((s) => s.physicsSession);
  const savePhysicsSetting = useStore((s) => s.savePhysicsSetting);
  // A file the viewer may not change (useReadOnly's note) keeps the switch for the session, with no offer to save it.
  const readOnly = useReadOnly();
  const setSolverActivation = useStore((s) => s.setSolverActivation);
  const addDynamicsSource = useStore((s) => s.addDynamicsSource);
  const removeDynamicsSource = useStore((s) => s.removeDynamicsSource);
  const updateDynamicsSource = useStore((s) => s.updateDynamicsSource);

  const dyn = doc.dynamics ?? {};
  const bindings = dyn.bindings ?? [];
  const sources = dyn.sources ?? [];
  const bindingFor = (feature: string) => bindings.find((b) => b.feature === feature);

  const environment = environmentForDocument(doc);
  const gravityOn = environment.gravityMps2.some((g) => g !== 0);
  const groundOn = dyn.ground?.enabled !== false;
  // The switch reads the session's view: turning physics on is viewing, and the file is written only by its Save.
  const physicsOn = isPhysicsOn(sessionDynamics(doc.dynamics, physicsSession));
  const unsaved = physicsSession !== null && physicsSession !== isPhysicsOn(dyn);

  const resolvedBodyMeta = effectiveBodyMeta(doc, rebuildResult);
  const solids = rebuildResult?.bodies ?? [];
  const meshes = rebuildResult?.meshBodies ?? [];
  const hasGeometry = solids.length > 0 || meshes.length > 0;

  return (
    <>
      <Section id="dynamics" title={t("sectionDynamics")} defaultOpen={true}>
        {/* ONE-CLICK default: turn on physics = rigid collision (live at edit-time) + gravity + ground.
              Everything below is optional refinement. This is what a consumer reaches for first. */}
        <button
          type="button"
          className="threed-dyn-primary"
          aria-pressed={physicsOn}
          title={physicsOn ? t("primaryOnTitle") : t("primaryOffTitle")}
          onClick={() => setPhysicsOn(!physicsOn)}
        >
          {physicsOn ? t("primaryOnLabel") : t("primaryOffLabel")}
        </button>
        <div className="pl-hint">{physicsOn ? t("primaryOnHint") : t("primaryOffHint")}</div>
        {unsaved && !readOnly && (
          <button type="button" className="threed-dyn-save" data-save-physics="" title={t("savePhysicsHint")} onClick={() => savePhysicsSetting()}>
            {t("savePhysics")}
          </button>
        )}
        {!hasGeometry && <div className="hintline">{t("noGeometryHint")}</div>}

        {/* PER-TYPE ACTIVATION — each family gets a 4-stop slider: off → during animation → during
              simulation → always on (incl. edit-time). Assembly defaults to always on; the rest to during
              simulation. Every family with a level derives a node in the op graph (Feature Tree). */}
        <div className="threed-dyn-simhead">{t("whenEachRuns")}</div>
        <div className="threed-dyn-actlist">
          {DYN_FAMILIES.map((f) => {
            const level = activationOf(dyn, f.id);
            const idx = Math.max(
              0,
              ACTIVATION_STOPS.findIndex((l) => l.value === level),
            );
            const stop = ACTIVATION_STOPS[idx]!;
            const familyLabel = t(`families.${f.id}.label`);
            const familyHint = t(`families.${f.id}.hint`);
            const stopLabel = t(`activation.${stop.value}.label`);
            const stopHint = t(`activation.${stop.value}.hint`);
            return (
              <div key={f.id} className="threed-dyn-actrow" title={familyHint}>
                <div className="threed-dyn-actlabel">
                  <span className="name">{familyLabel}</span>
                  <span className={`lvl${level === "off" ? "off" : ""}`} title={stopHint}>
                    {stopLabel}
                  </span>
                </div>
                <input
                  type="range"
                  className="threed-dyn-actslider"
                  min={0}
                  max={3}
                  step={1}
                  value={idx}
                  aria-label={t("families.activationAria", { label: familyLabel })}
                  onChange={(e) =>
                    setSolverActivation(f.id, ACTIVATION_STOPS[Number(e.target.value)]!.value)
                  }
                />
                <div className="threed-dyn-actticks" aria-hidden="true">
                  {ACTIVATION_STOPS.map((l) => (
                    <span key={l.value} className={l.value === level ? "on" : ""}>
                      {t(`activation.${l.value}.short`)}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <label className="threed-dyn-row" title={t("gravityTitle")}>
          <span>{t("gravityLabel")}</span>
          <input
            type="checkbox"
            checked={gravityOn}
            // A georeferenced world's gravity follows its place, so the box cannot switch it off.
            disabled={environment.georeference !== undefined}
            onChange={(e) =>
              useStore.getState().commitDoc(
                {
                  ...doc,
                  environment: normalizeEnvironment({
                    ...environment,
                    gravityMps2: e.target.checked ? DEFAULT_ENVIRONMENT.gravityMps2 : [0, 0, 0],
                  }),
                },
                "environment",
              )
            }
          />
        </label>
        <label className="threed-dyn-row" title={t("groundTitle")}>
          <span>{t("groundLabel")}</span>
          <input
            type="checkbox"
            checked={groundOn}
            onChange={(e) =>
              setDynamics({ ground: { ...(dyn.ground ?? {}), enabled: e.target.checked } })
            }
          />
        </label>

        {/* Advanced: just the runtime target now (the solver families graduated to the prominent grid). */}
        <details className="threed-dyn-advanced">
          <summary>{t("advanced")}</summary>
          <div className="threed-dyn-row">
            <span>{t("runtimeLabel")}</span>
            <select
              value={dyn.backend ?? "auto"}
              title={t("runtimeTitle")}
              onChange={(e) =>
                setDynamics({ backend: e.target.value as "client" | "runtime" | "auto" })
              }
            >
              <option value="auto">{t("runtimeAuto")}</option>
              <option value="client">{t("runtimeClient")}</option>
              <option value="runtime">{t("runtimeBackend")}</option>
            </select>
          </div>
        </details>
      </Section>

      {/* Emitters — the sources that inject matter/energy the solvers transport. The Viewport renders +
          drags their gizmos; here you add/remove them and set rate/radius. */}
      <PlaceSection />

      <Section id="dynamics-sources" title={t("sectionSources")} defaultOpen={false}>
        <div className="threed-dyn-addrow">
          {SOURCE_KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="threed-dyn-addbtn"
              title={t("sources.addTitle", { kind: t(`sourceKinds.${k.kind}.buttonLower`) })}
              onClick={() => addDynamicsSource(defaultSource(k.kind, newSourceId(k.kind)))}
            >
              + {t(`sourceKinds.${k.kind}.button`)}
            </button>
          ))}
        </div>
        {sources.length === 0 ? (
          <div className="hintline">{t("sources.emptyHint")}</div>
        ) : (
          <div className="scroll">
            {sources.map((s) => (
              <div key={s.id} className="threed-dyn-source">
                <label className="threed-dyn-fixed" title={t("sources.toggleTitle")}>
                  <input
                    type="checkbox"
                    checked={s.enabled !== false}
                    onChange={(e) => updateDynamicsSource(s.id, { enabled: e.target.checked })}
                  />
                </label>
                <span className="name">{t(`sourceKinds.${s.kind}.display`)}</span>
                <label className="threed-dyn-num" title={t("sources.rateTitle")}>
                  {t("sources.rateLabel")}
                  <input
                    type="number"
                    step={1}
                    value={s.rate ?? 0}
                    onChange={(e) =>
                      updateDynamicsSource(s.id, { rate: Number(e.target.value) || 0 })
                    }
                  />
                </label>
                <label className="threed-dyn-num" title={t("sources.radiusTitle")}>
                  r
                  <input
                    type="number"
                    step={1}
                    min={0}
                    value={s.radius ?? 0}
                    onChange={(e) =>
                      updateDynamicsSource(s.id, {
                        radius: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </label>
                <span className="actions">
                  <button
                    title={t("sources.removeTitle")}
                    onClick={() => removeDynamicsSource(s.id)}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* Constraints (assembly) — re-homed from the former standalone Assembly mode: authoring the mates
          that feed the constraint dynamics node. */}
      <ConstraintsPanel />
      <SceneConstraintsPanel />
      {/* Joints: the mechanism's own motion — the body that moves, the body it moves relative to, and its drive. */}
      <JointsPanel />
      {/* A cloth's fabric, its collision group and the forces it reads. */}
      <ClothPanel />
      <OperationsPanel />

      <Section id="dynamics-bodies" title={t("sectionBodies")} defaultOpen={false}>
        {solids.length === 0 && meshes.length === 0 ? (
          <div className="hintline">{t("bodies.emptyHint")}</div>
        ) : (
          <div className="scroll">
            {solids.map((b, i) => {
              const binding = bindingFor(b.id);
              return (
                <div key={b.id} className="threed-dyn-body">
                  <span className="name">
                    {resolvedBodyMeta[b.id]?.name ?? t("bodies.defaultName", { index: i + 1 })}
                  </span>
                  <label className="threed-dyn-fixed" title={t("bodies.pinTitle")}>
                    <input
                      type="checkbox"
                      checked={binding?.fixed ?? false}
                      onChange={(e) =>
                        setBodyDynamics(b.id, { solver: "rigid", fixed: e.target.checked })
                      }
                    />
                    {t("bodies.fixedLabel")}
                  </label>
                </div>
              );
            })}
            {meshes.map((m) => {
              const binding = bindingFor(m.featureId);
              const solver = binding?.solver ?? "rigid";
              const name = doc.features[m.featureId]?.name ?? m.featureId;
              return (
                <div key={m.id} className="threed-dyn-body">
                  <span className="name">{name}</span>
                  <select
                    className="threed-dyn-solver"
                    value={solver}
                    title={t("bodies.solverTitle")}
                    aria-label={t("bodies.solverOf", { name })}
                    onChange={(e) =>
                      setBodyDynamics(m.featureId, { solver: e.target.value as DynamicsSolver })
                    }
                  >
                    {BODY_SOLVERS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {t(`bodySolvers.${s.id}`)}
                      </option>
                    ))}
                  </select>
                  {solver === "rigid" && (
                    <label className="threed-dyn-fixed" title={t("bodies.pinTitle")}>
                      <input
                        type="checkbox"
                        checked={binding?.fixed ?? false}
                        aria-label={t("bodies.fixedOf", { name })}
                        onChange={(e) => setBodyDynamics(m.featureId, { fixed: e.target.checked })}
                      />
                      {t("bodies.fixedLabel")}
                    </label>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="pl-hint">{t("bodies.playHint")}</div>
      </Section>
    </>
  );
}

/**
 * Where the world stands: a latitude and longitude make the document georeferenced (`environment.georeference`, the
 * widest 1 mrad frame at that point: geo-core `frameAt`). Its gravity then follows the place, and the viewport streams
 * the real ground around the camera (./terrainLayer). Removing the place makes it a design in an abstract box again.
 */
function PlaceSection() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.dynamicsPanel");
  const doc = useStore((s) => s.doc);
  const environment = environmentForDocument(doc);
  const placed = environment.georeference;
  const [lat, setLat] = useState(placed ? String(placed.origin.latDeg) : "");
  const [lon, setLon] = useState(placed ? String(placed.origin.lonDeg) : "");
  const latDeg = Number(lat), lonDeg = Number(lon);
  const valid = lat.trim() !== "" && lon.trim() !== "" && Math.abs(latDeg) <= 85 && Math.abs(lonDeg) <= 180;
  const commit = (georeference: ReturnType<typeof frameAt> | undefined) =>
    useStore.getState().commitDoc(
      { ...doc, environment: normalizeEnvironment({ ...environment, georeference }) },
      "environment",
    );
  return (
    <Section id="dynamics-place" title={t("place.section")} defaultOpen={placed !== undefined}>
      <div className="hintline">
        {placed
          ? t("place.placedHint", { lat: placed.origin.latDeg.toFixed(4), lon: placed.origin.lonDeg.toFixed(4), km: (placed.extentM / 1000).toFixed(1) })
          : t("place.emptyHint")}
      </div>
      <label className="threed-dyn-row">
        <span>{t("place.latitude")}</span>
        <input type="number" step="any" min={-85} max={85} value={lat} aria-label={t("place.latitude")} onChange={(e) => setLat(e.target.value)} />
      </label>
      <label className="threed-dyn-row">
        <span>{t("place.longitude")}</span>
        <input type="number" step="any" min={-180} max={180} value={lon} aria-label={t("place.longitude")} onChange={(e) => setLon(e.target.value)} />
      </label>
      <div className="threed-dyn-addrow">
        <button type="button" className="threed-dyn-addbtn" disabled={!valid} title={t("place.standTitle")} onClick={() => commit(frameAt({ latDeg, lonDeg, heightM: 0 }))}>
          {t("place.stand")}
        </button>
        {placed && (
          <button type="button" className="threed-dyn-addbtn" title={t("place.removeTitle")} onClick={() => commit(undefined)}>
            {t("place.remove")}
          </button>
        )}
      </div>
      {placed && <CapturesRows placed={placed.origin} />}
    </Section>
  );
}

/**
 * The captured places a georeferenced document draws as Gaussian splats (`<capture>`, ./splatCaptures): each by its
 * file, with a remove button; a ref adds one. A capture folder stands where its pipeline georeferenced it; one `.ply`
 * or `.spz` stands at the world's origin until its code says where (`at`) and whose it is (its licence, credit, date).
 */
function CapturesRows({ placed }: { placed: { latDeg: number; lonDeg: number; heightM: number } }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.dynamicsPanel");
  const doc = useStore((s) => s.doc);
  const captures = doc.captures ?? [];
  const [src, setSrc] = useState("");
  const how = captureSourceOf(src.trim());
  const commit = (next: PlacedCapture[]) => useStore.getState().commitDoc({ ...doc, captures: next.length ? next : undefined }, "captures");
  const add = () => {
    const ref = src.trim();
    const stem = (ref.replace(/\/capture\.json$/, "").split("/").pop() ?? "capture").replace(/\.(ply|spz)$/i, "").replace(/[^A-Za-z0-9_.-]+/g, "-") || "capture";
    let id = stem;
    for (let n = 2; captures.some((c) => c.id === id); n++) id = `${stem}-${n}`;
    commit([...captures, { id, src: ref, ...(how?.kind === "file" ? { at: { ...placed, headingDeg: 0 } } : {}) }]);
    setSrc("");
  };
  return (
    <>
      <div className="hintline">{t("place.capturesHint")}</div>
      {captures.map((c) => (
        <div key={c.id} className="threed-dyn-row" data-capture={c.id}>
          <span title={c.src}>{c.id}</span>
          <span className="actions">
            <button type="button" title={t("place.captureRemove", { id: c.id })} aria-label={t("place.captureRemove", { id: c.id })} onClick={() => commit(captures.filter((x) => x.id !== c.id))}>
              <Trash2 size={14} />
            </button>
          </span>
        </div>
      ))}
      <label className="threed-dyn-row">
        <span>{t("place.captureSrc")}</span>
        <input type="text" value={src} aria-label={t("place.captureSrc")} placeholder="cloud://…/capture.json" onChange={(e) => setSrc(e.target.value)} />
      </label>
      {src.trim() && !how && <div className="hintline">{t("place.captureNotOne")}</div>}
      <div className="threed-dyn-addrow">
        <button type="button" className="threed-dyn-addbtn" disabled={!how} title={t("place.captureAddTitle")} onClick={add}>
          {t("place.captureAdd")}
        </button>
      </div>
    </>
  );
}

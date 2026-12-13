import { track } from "@commandagi/appkit-ui/host";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import {
  emptyOptSpec,
  type OptSpec,
  type OptObjective,
  type OptParam,
  type OptObjectiveKind,
  type OptComparator,
} from "@commandagi/3d-core/targets/opt-graph";

/**
 * Parametric op-graph optimizer panel. Declare OBJECTIVES (measurable outputs of the model + a desired
 * value + comparator + weight) and the free PARAMETERS (feature numeric fields) to tune; Run tunes the
 * params to satisfy the objectives, and Auto re-runs whenever an input (any other feature) changes.
 */

const OBJ_KIND_IDS: OptObjectiveKind[] = [
  "volume",
  "mass",
  "bboxX",
  "bboxY",
  "bboxZ",
  "surfaceArea",
  "expr",
];
// Pure mathematical/CAD notation (=, ≤, ≥) — left untranslated, same class as Toolbar.tsx's axis codes.
const COMPARATORS: { id: OptComparator; label: string }[] = [
  { id: "eq", label: "=" },
  { id: "lte", label: "≤" },
  { id: "gte", label: "≥" },
];

/** Numeric field paths a feature exposes as tunable parameters. */
function numericFields(feature: any): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(feature ?? {})) {
    if (k === "id" || k === "type" || k === "name") continue;
    if (typeof v === "number") out.push(k);
    else if (Array.isArray(v) && v.every((n) => typeof n === "number"))
      v.forEach((_, i) => out.push(`${k}.${i}`));
  }
  return out;
}

let objSeq = 0;
const newId = () =>
  `obj_${(objSeq++).toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;

export function OptimizePanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.optimizePanel");
  const doc = useStore((s) => s.doc);
  const setOptimization = useStore((s) => s.setOptimization);
  const runOptimizeNow = useStore((s) => s.runOptimizeNow);
  const result = useStore((s) => s.lastOptResult);
  const running = useStore((s) => !!s.optimizationController);
  const cancelOptimize = useStore((s) => s.cancelOptimize);
  const error = useStore((s) => s.optimizationError);
  const kernelReady = useStore((s) => s.kernelStatus === "ready");

  const spec: OptSpec | undefined = doc.optimization;
  // The reactive auto-run lives in App (always mounted), so it fires no matter which tab is open.

  const update = (patch: Partial<OptSpec>) =>
    setOptimization({ ...(spec ?? emptyOptSpec()), ...patch });

  if (!spec) {
    return (
      <Section id="optimize" title={t("title")} defaultOpen={false}>
        <div className="hintline">{t("hint")}</div>
        <button onClick={() => setOptimization(emptyOptSpec())} style={{ marginTop: 6 }}>
          {t("setupButton")}
        </button>
      </Section>
    );
  }

  const features = Object.values(doc.features);
  const setObjective = (i: number, patch: Partial<OptObjective>) => {
    const objectives = spec.objectives.map((o, k) => (k === i ? { ...o, ...patch } : o));
    update({ objectives });
  };
  const setParam = (i: number, patch: Partial<OptParam>) => {
    const params = spec.params.map((p, k) => (k === i ? { ...p, ...patch } : p));
    update({ params });
  };

  return (
    <Section
      id="optimize"
      title={t("title")}
      defaultOpen={false}
      bodyClassName="section-body opt-panel"
    >
      <div className="opt-sub">{t("objectivesLabel")}</div>
      {spec.objectives.length === 0 && <div className="hintline">{t("noObjectivesHint")}</div>}
      {spec.objectives.map((o, i) => (
        <div key={o.id} className="opt-row">
          <select
            value={o.kind}
            onChange={(e) => setObjective(i, { kind: e.target.value as OptObjectiveKind })}
          >
            {OBJ_KIND_IDS.map((id) => (
              <option key={id} value={id}>
                {t(`objKinds.${id}`)}
              </option>
            ))}
          </select>
          {o.kind === "expr" && (
            <input
              className="opt-expr"
              placeholder={t("exprPlaceholder")}
              value={o.expr ?? ""}
              onChange={(e) => setObjective(i, { expr: e.target.value })}
            />
          )}
          <div className="opt-line">
            <select
              value={o.comparator}
              onChange={(e) => setObjective(i, { comparator: e.target.value as OptComparator })}
            >
              {COMPARATORS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <input
              type="number"
              value={o.target}
              title={t("targetValueTitle")}
              onChange={(e) => setObjective(i, { target: Number(e.target.value) })}
            />
            <input
              type="number"
              step={0.1}
              value={o.weight}
              title={t("weightTitle")}
              style={{ width: 52 }}
              onChange={(e) => setObjective(i, { weight: Number(e.target.value) })}
            />
            <button
              title={t("removeTitle")}
              onClick={() => update({ objectives: spec.objectives.filter((_, k) => k !== i) })}
            >
              ✕
            </button>
          </div>
        </div>
      ))}
      <button
        className="opt-add"
        onClick={() =>
          update({
            objectives: [
              ...spec.objectives,
              { id: newId(), kind: "volume", comparator: "eq", target: 1000, weight: 1 },
            ],
          })
        }
      >
        {t("addObjectiveButton")}
      </button>

      <div className="opt-sub">{t("parametersLabel")}</div>
      {spec.params.length === 0 && <div className="hintline">{t("noParamsHint")}</div>}
      {spec.params.map((p, i) => {
        const feat: any = doc.features[p.featureId];
        const fields = numericFields(feat);
        return (
          <div key={i} className="opt-row">
            <div className="opt-line">
              <select
                value={p.featureId}
                onChange={(e) => setParam(i, { featureId: e.target.value, field: "" })}
              >
                <option value="">{t("featurePlaceholder")}</option>
                {features.map((f: any) => (
                  <option key={f.id} value={f.id}>
                    {f.name || f.type}
                  </option>
                ))}
              </select>
              <select value={p.field} onChange={(e) => setParam(i, { field: e.target.value })}>
                <option value="">{t("fieldPlaceholder")}</option>
                {fields.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <button
                title={t("removeTitle")}
                onClick={() => update({ params: spec.params.filter((_, k) => k !== i) })}
              >
                ✕
              </button>
            </div>
            <div className="opt-line">
              <input
                type="number"
                placeholder={t("minPlaceholder")}
                value={p.min ?? ""}
                style={{ width: 60 }}
                onChange={(e) =>
                  setParam(i, { min: e.target.value === "" ? undefined : Number(e.target.value) })
                }
              />
              <input
                type="number"
                placeholder={t("maxPlaceholder")}
                value={p.max ?? ""}
                style={{ width: 60 }}
                onChange={(e) =>
                  setParam(i, { max: e.target.value === "" ? undefined : Number(e.target.value) })
                }
              />
            </div>
          </div>
        );
      })}
      <button
        className="opt-add"
        onClick={() => update({ params: [...spec.params, { featureId: "", field: "" }] })}
      >
        {t("addParameterButton")}
      </button>

      <div className="opt-actions">
        <label className="opt-auto" title={t("autoTitle")}>
          <input
            type="checkbox"
            checked={!!spec.auto}
            onChange={(e) => update({ auto: e.target.checked })}
          />
          {t("autoLabel")}
        </label>
        <button
          className="opt-run"
          disabled={
            running ||
            !kernelReady ||
            !spec.params.some((p) => p.featureId && p.field) ||
            spec.objectives.length === 0
          }
          onClick={() => {
            track("3d.optimize.run");
            void runOptimizeNow();
          }}
        >
          {running ? t("runningButton") : t("runButton")}
        </button>
        {running && (
          <button
            onClick={() => {
              track("3d.optimize.cancel");
              cancelOptimize();
            }}
          >
            {t("cancelButton")}
          </button>
        )}
      </div>

      {error && <div role="alert">{error}</div>}
      {result && (
        <div className="opt-result">
          <div className="opt-sub">
            {t("resultLabel")}{" "}
            {result.converged
              ? `· ${t("resultConverged")}`
              : `· ${t("resultEvals", { count: result.evaluations })}`}
          </div>
          {result.residuals.map((r) => (
            <div key={r.id} className="opt-res-row">
              <span style={{ color: r.satisfied ? "var(--good)" : "var(--bad, #c66)" }}>
                {r.satisfied ? "✓" : "✕"}
              </span>
              <span className="opt-res-label">{r.label}</span>
              <span className="opt-res-val">
                {r.achieved.toFixed(2)}{" "}
                {r.comparator === "eq" ? "=" : r.comparator === "lte" ? "≤" : "≥"} {r.target}
              </span>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

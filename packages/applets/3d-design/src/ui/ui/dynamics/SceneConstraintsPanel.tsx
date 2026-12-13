"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Section } from "../Section";
import { useThreeDHost } from "../host";
import { useDocumentStore } from "../../store/context";
import { useTranslations } from "../../../messages";
import {
  sceneTargetSources,
  sceneTargetOptions,
  captureSceneTargetOption,
} from "@commandagi/3d-core/scene-authoring";
import {
  sceneConstraintResiduals,
  type SceneConstraint,
  type SceneConstraintSpec,
  type SceneTargetRef,
} from "@commandagi/3d-core/scene-constraints";
import { createSceneSolveTask } from "./sceneSolveTask";

const empty = (): SceneConstraintSpec => ({ version: 1, variables: [], constraints: [] });
export function SceneConstraintsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sceneConstraints");
  const doc = useStore((s) => s.doc),
    host = useThreeDHost();
  const task = useMemo(createSceneSolveTask, []),
    identity = useRef(host),
    request = useRef(0);
  identity.current = host;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [a, setA] = useState<SceneTargetRef | null>(null),
    [b, setB] = useState<SceneTargetRef | null>(null);
  const [kind, setKind] = useState<SceneConstraint["kind"]>("distance"),
    [value, setValue] = useState(10),
    [tolerance, setTolerance] = useState(0.001);
  const [featureId, setFeatureId] = useState(""),
    [field, setField] = useState(""),
    [min, setMin] = useState(-100),
    [max, setMax] = useState(100);
  const spec = doc.sceneConstraints ?? empty();
  useEffect(() => {
    request.current++;
    task.cancel();
    setBusy(false);
    return () => {
      request.current++;
      task.cancel();
    };
  }, [doc, host.canEdit, host.solveThreeDScene, task]);
  useEffect(() => {
    setA(null);
    setB(null);
    setError(null);
    useStore.setState({
      sceneTargetSource: null,
      sceneTargetPick: null,
      sceneTargetPreview: null,
      sceneConstraintSelection: null,
    });
    return () =>
      useStore.setState({
        sceneTargetSource: null,
        sceneTargetPick: null,
        sceneTargetPreview: null,
      });
  }, [doc.id]);
  let residuals: ReturnType<typeof sceneConstraintResiduals> = [];
  let invalid: string | null = null;
  try {
    residuals = sceneConstraintResiduals(doc);
  } catch (e) {
    invalid = e instanceof Error ? e.message : t("invalid");
  }
  const change = (update: (s: SceneConstraintSpec) => SceneConstraintSpec) => {
    if (!identity.current.canEdit) return;
    useStore
      .getState()
      .setDoc((d) => ({ ...d, sceneConstraints: update(d.sceneConstraints ?? empty()) }));
    setError(null);
  };
  const solve = async () => {
    if (!host.canEdit || !host.solveThreeDScene) return;
    const initial = host,
      mine = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const result = await task.run(
        doc,
        host.solveThreeDScene,
        () =>
          identity.current === initial && identity.current.canEdit
            ? useStore.getState().doc
            : { ...doc },
        (next) => useStore.getState().setDoc(() => next),
      );
      if (request.current === mine && result && result.sceneStatus !== "satisfied")
        setError(
          result.note ?? (result.sceneStatus === "unsatisfied" ? t("unsatisfied") : t("refused")),
        );
    } catch (e) {
      if (request.current === mine) setError(e instanceof Error ? e.message : t("failed"));
    } finally {
      if (request.current === mine) setBusy(false);
    }
  };
  const variableFeature = doc.features[featureId];
  const fields = useMemo(() => {
    const f = variableFeature;
    if (!f) return [];
    if (f.type === "meshBody" && f.positions.length <= 4096 * 3)
      return f.positions.map((_, i) => `positions.${i}`);
    if (f.type === "sketch")
      return Object.keys(f.sketch.points).flatMap((id) => [
        `sketch.points.${id}.x`,
        `sketch.points.${id}.y`,
      ]);
    if (f.type === "datumPlane") return ["offset"];
    return [];
  }, [variableFeature]);
  return (
    <Section id="scene-constraints" title={t("title")} defaultOpen={false}>
      <p className="pl-hint">{t("scope")}</p>
      <fieldset disabled={!host.canEdit || busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <TargetPicker label={t("targetA")} onPick={setA} />
        <TargetPicker label={t("targetB")} onPick={setB} />
        <select
          aria-label={t("relation")}
          value={kind}
          onChange={(e) => setKind(e.target.value as SceneConstraint["kind"])}
        >
          {(
            [
              "distance",
              "coincident",
              "parallel",
              "perpendicular",
              "angle",
              "pointOnPlane",
            ] as const
          ).map((k) => (
            <option key={k} value={k}>
              {t(`relations.${k}`)}
            </option>
          ))}
        </select>
        {(kind === "distance" || kind === "angle") && (
          <label>
            {t("value")}
            <input type="number" value={value} onChange={(e) => setValue(Number(e.target.value))} />
          </label>
        )}
        <label>
          {t("tolerance")}
          <input
            type="number"
            min={0.000001}
            max={1}
            step={0.001}
            value={tolerance}
            onChange={(e) => setTolerance(Number(e.target.value))}
          />
        </label>
        <button
          disabled={!a || !b || spec.constraints.length >= 32}
          onClick={() => {
            if (a && b)
              change((s) => ({
                ...s,
                constraints: [
                  ...s.constraints,
                  {
                    id: crypto.randomUUID(),
                    kind,
                    a,
                    b,
                    value: kind === "distance" || kind === "angle" ? value : undefined,
                    tolerance,
                  },
                ],
              }));
          }}
        >
          {t("addRelation")}
        </button>
        <div className="threed-dyn-subhead">{t("variables")}</div>
        <select
          aria-label={t("feature")}
          value={featureId}
          onChange={(e) => {
            setFeatureId(e.target.value);
            setField("");
          }}
        >
          <option value="">{t("selectFeature")}</option>
          {Object.values(doc.features)
            .filter((f) => !f.suppressed && ["meshBody", "sketch", "datumPlane"].includes(f.type))
            .map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
        </select>
        <select aria-label={t("field")} value={field} onChange={(e) => setField(e.target.value)}>
          <option value="">{t("selectField")}</option>
          {fields.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <label>
          {t("minimum")}
          <input type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} />
        </label>
        <label>
          {t("maximum")}
          <input type="number" value={max} onChange={(e) => setMax(Number(e.target.value))} />
        </label>
        <button
          disabled={
            !featureId ||
            !field ||
            spec.variables.length >= 12 ||
            spec.variables.some((v) => v.featureId === featureId && v.field === field)
          }
          onClick={() =>
            change((s) => ({ ...s, variables: [...s.variables, { featureId, field, min, max }] }))
          }
        >
          {t("addVariable")}
        </button>
        {spec.variables.map((v, i) => (
          <div key={`${v.featureId}:${v.field}`} className="tree-item">
            <span>
              {doc.features[v.featureId]?.name ?? v.featureId} · {v.field}
            </span>
            <input
              aria-label={t("minimum")}
              type="number"
              value={v.min}
              onChange={(e) =>
                change((s) => ({
                  ...s,
                  variables: s.variables.map((x, j) =>
                    j === i ? { ...x, min: Number(e.target.value) } : x,
                  ),
                }))
              }
            />
            <input
              aria-label={t("maximum")}
              type="number"
              value={v.max}
              onChange={(e) =>
                change((s) => ({
                  ...s,
                  variables: s.variables.map((x, j) =>
                    j === i ? { ...x, max: Number(e.target.value) } : x,
                  ),
                }))
              }
            />
            <button
              title={t("remove")}
              onClick={() =>
                change((s) => ({ ...s, variables: s.variables.filter((_, j) => i !== j) }))
              }
            >
              ×
            </button>
          </div>
        ))}
        {spec.constraints.map((c) => {
          const r = residuals.find((r) => r.id === c.id);
          return (
            <div key={c.id} className="tree-item">
              <button onClick={() => useStore.setState({ sceneConstraintSelection: c.id })}>
                {t(`relations.${c.kind}`)}
              </button>
              {(c.kind === "distance" || c.kind === "angle") && (
                <input
                  aria-label={t("value")}
                  type="number"
                  value={c.value ?? 0}
                  onChange={(e) =>
                    change((s) => ({
                      ...s,
                      constraints: s.constraints.map((x) =>
                        x.id === c.id ? { ...x, value: Number(e.target.value) } : x,
                      ),
                    }))
                  }
                />
              )}
              <input
                aria-label={t("tolerance")}
                type="number"
                step={0.001}
                value={c.tolerance}
                onChange={(e) =>
                  change((s) => ({
                    ...s,
                    constraints: s.constraints.map((x) =>
                      x.id === c.id ? { ...x, tolerance: Number(e.target.value) } : x,
                    ),
                  }))
                }
              />
              <span title={t("residual")}>
                {r ? `${r.satisfied ? "✓" : "!"} ${r.error.toPrecision(4)}` : "!"}
              </span>
              <button
                title={t("remove")}
                onClick={() =>
                  change((s) => ({ ...s, constraints: s.constraints.filter((x) => x.id !== c.id) }))
                }
              >
                ×
              </button>
            </div>
          );
        })}
        <button
          disabled={!host.solveThreeDScene || !spec.constraints.length || !spec.variables.length}
          onClick={() => void solve()}
        >
          {busy ? t("solving") : t("solve")}
        </button>
      </fieldset>
      {busy && (
        <button
          onClick={() => {
            request.current++;
            task.cancel();
            setBusy(false);
          }}
        >
          {t("cancel")}
        </button>
      )}
      {!host.solveThreeDScene && <p className="pl-hint">{t("unavailable")}</p>}
      {(error || invalid) && <p role="alert">{error ?? invalid}</p>}
    </Section>
  );
}
function TargetPicker({
  label,
  onPick,
}: {
  label: string;
  onPick: (ref: SceneTargetRef | null) => void;
}) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sceneConstraints"),
    doc = useStore((s) => s.doc);
  const picked = useStore((s) => s.sceneTargetPick);
  useEffect(() => {
    if (picked?.slot === label) onPick(picked.ref);
  }, [picked, label, onPick]);
  const [source, setSource] = useState(""),
    [key, setKey] = useState("");
  const options = useMemo(() => sceneTargetOptions(doc, source), [doc, source]);
  useEffect(() => {
    onPick(null);
    setSource("");
    setKey("");
  }, [doc.id]);
  const select = (key: string) => {
    setKey(key);
    try {
      const ref = captureSceneTargetOption(doc, source, key);
      onPick(ref);
      useStore.setState({ sceneTargetPreview: ref });
    } catch {
      onPick(null);
      useStore.setState({ sceneTargetPreview: null });
    }
  };
  return (
    <div>
      <label>
        {label}
        <select
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setKey("");
            onPick(null);
            useStore.setState({
              sceneTargetSource: e.target.value ? { slot: label, sourceId: e.target.value } : null,
            });
          }}
        >
          <option value="">{t("selectFeature")}</option>
          {sceneTargetSources(doc).map((source) => (
            <option key={source.id} value={source.id}>
              {source.name}
            </option>
          ))}
        </select>
      </label>
      <select aria-label={label} value={key} onChange={(e) => select(e.target.value)}>
        <option value="">{t("selectTarget")}</option>
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {t(`targets.${o.kind}`)} {o.entity}
          </option>
        ))}
      </select>
    </div>
  );
}

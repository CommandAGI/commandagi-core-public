/**
 * THE FACES AND EDGES A FEATURE TAKES, IN WORDS, AND THEIR QUERIES EDITED (docs/formats.md § a 3D document as it is
 * built: faces and edges are picked or chosen).
 *
 * Under a feature's fields in the inspector: each field that holds faces or edges, each of its targets. A query
 * (`{ kind, select }`) says its tests in words, how many faces or edges it chooses now on the bodies the feature acts
 * on, and lets each test be changed, removed or added. A pick says where it is and can become a query that chooses
 * what it picked ("Choose by query"). Every edit goes through the store's `updateFeature`, so a document in code gets
 * the change written into its file. The words and the edits are `../model/selector-edit.ts`; the counts and the query a
 * pick becomes come from the 3D service's `choices` op, which reads them with the same module on the rebuild's kernel.
 */
import { useEffect, useState } from "react";
import type { Feature, TopoQuery, TopoRange, TopoRef, TopoSelector, TopoTarget, Vec3 } from "@commandagi/3d-core/types";
import { isTopoSelector } from "@commandagi/3d-core/types";
import { useDocumentStore } from "../store/context";
import { buildRequest } from "../store/hostBridge";
import { useTranslations } from "../../messages";
import {
  EDGE_GEOMETRIES,
  FACE_GEOMETRIES,
  QUERY_TESTS,
  defaultTestValue,
  directionText,
  parseVector,
  pointText,
  queryWords,
  targetFields,
  testShape,
  withTest,
  type QueryTest,
  type QueryWord,
} from "../model/selector-edit";

type T = ReturnType<typeof useTranslations>;

/** A query's tests as one sentence of the resolver's words: "plane, facing +Z, farthest along +Z". */
export function querySentence(t: T, words: QueryWord[], featureName: (id: string) => string = (id) => id): string {
  return words
    .map((w) => {
      if (w.test === "geometry") return t(`says.geometry`, { value: t(`geometry.${w.value}`) });
      if (w.test === "createdBy") return t("says.createdBy", { value: featureName(w.value) });
      if (w.nested) return t(`says.${w.test}`, { value: w.nested.map((n) => querySentence(t, n, featureName)).join(` ${t("or")} `) });
      return t(`says.${w.test}`, { value: w.value });
    })
    .join(", ");
}

/** A field's value (one target, or a list) in words, for the op panel's pick field: a query's sentence, else how many are picked. */
export function targetsInWords(t: T, value: unknown): string | undefined {
  const list = (Array.isArray(value) ? value : [value]) as TopoTarget[];
  const queries = list.filter(isTopoSelector);
  if (!queries.length) return undefined;
  const picks = list.length - queries.length;
  const said = queries.map((q) => t(q.kind === "face" ? "facesThat" : "edgesThat", { query: querySentence(t, queryWords(q.select)) }));
  return [...said, ...(picks ? [t("andPicked", { count: picks })] : [])].join("; ");
}

/** What the 3D service says one target chooses now (its `choices` op), and for a pick the query that chooses it. */
type Choice = ({ count: number } | { error: string }) & { query?: TopoSelector | null };

/**
 * Each target's choice, asked of the 3D service after each rebuild (the page holds no kernel: the service rebuilds and
 * reads the bodies as they stood when the feature ran). Null while it is asked, or where no service is reachable.
 */
function useChoices(featureId: string, targets: TopoTarget[]): Choice[] | null {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const result = useStore((s) => s.rebuildResult);
  const key = JSON.stringify(targets);
  const [out, setOut] = useState<{ key: string; doc: unknown; choices: Choice[] } | null>(null);
  useEffect(() => {
    const host = useStore.hostBridge.get();
    const op = host?.op;
    if (!op || !targets.length || !result) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      buildRequest(host, doc)
        .then((request) => op("choices", { ...request, feature: featureId, targets }, controller.signal) as Promise<{ targets: Choice[] }>)
        .then(
          (answer) => {
            if (!controller.signal.aborted) setOut({ key, doc, choices: answer.targets });
          },
          (e) => {
            if (!controller.signal.aborted) setOut({ key, doc, choices: targets.map(() => ({ error: e instanceof Error ? e.message : String(e) })) });
          },
        );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `targets` is read through `key`: a new array of the same targets asks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureId, key, doc, result]);
  return out && out.key === key && out.doc === doc ? out.choices : null;
}

export function SelectorEditor({ feature, disabled }: { feature: Feature; disabled?: boolean }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.selectorEditor");
  const doc = useStore((s) => s.doc);
  const fields = targetFields(feature as unknown as Record<string, unknown>);
  const choices = useChoices(feature.id, fields.flatMap((f) => f.targets));
  if (!fields.length) return null;
  let flat = 0;
  const order = Object.keys(doc.features);
  const earlier = order.slice(0, Math.max(0, order.indexOf(feature.id))).map((id) => ({ id, name: doc.features[id]?.name || id }));
  const featureName = (id: string) => doc.features[id]?.name || id;
  const write = (field: string, single: boolean, targets: TopoTarget[]) =>
    useStore.getState().updateFeature(feature.id, { [field]: single ? targets[0] : targets } as Partial<Feature>);

  return (
    <div className="threed-eng" data-selector-editor={feature.id}>
      {fields.map(({ field, targets, single }) => (
        <div key={field} data-targets={field}>
          <div className="muted">
            <code>{field}</code>
          </div>
          {targets.map((target, i) => {
            const set = (next: TopoTarget) => write(field, single, targets.map((x, k) => (k === i ? next : x)));
            const counted = choices?.[flat++] ?? null;
            return (
              <div key={i} className="declared-check" data-target={`${field}.${i}`}>
                {isTopoSelector(target) ? (
                  <QueryTarget target={target} counted={counted} earlier={earlier} featureName={featureName} disabled={disabled} onChange={set} t={t} />
                ) : (
                  <PickTarget
                    target={target}
                    counted={counted}
                    disabled={disabled || !counted?.query}
                    onQuery={() => {
                      if (counted?.query) set(counted.query);
                    }}
                    t={t}
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Count({ counted, t }: { counted: Choice | null; t: T }) {
  if (!counted) return null;
  if ("error" in counted)
    return (
      <span className="badge bad" data-chosen="error" title={counted.error}>
        {t("cannotRead")}
      </span>
    );
  return (
    <span className={`badge ${counted.count ? "" : "bad"}`} data-chosen={counted.count}>
      {t("chosen", { count: counted.count })}
    </span>
  );
}

function PickTarget({ target, counted, disabled, onQuery, t }: { target: TopoRef; counted: Choice | null; disabled?: boolean; onQuery: () => void; t: T }) {
  return (
    <div className="threed-eng-row">
      <span>{t(target.kind === "edge" ? "pickedEdge" : "pickedFace", { at: pointText(target.signature.point as Vec3) })}</span>
      <Count counted={counted} t={t} />
      <button type="button" className="btn sm" data-choose-by-query="" disabled={disabled} onClick={onQuery}>
        {t("chooseByQuery")}
      </button>
    </div>
  );
}

function QueryTarget({
  target,
  counted,
  earlier,
  featureName,
  disabled,
  onChange,
  t,
}: {
  target: TopoSelector;
  counted: Choice | null;
  earlier: { id: string; name: string }[];
  featureName: (id: string) => string;
  disabled?: boolean;
  onChange: (next: TopoSelector) => void;
  t: T;
}) {
  const kind = target.kind;
  const q = target.select;
  return (
    <div data-query={kind}>
      <div className="threed-eng-row">
        <span data-query-words="">{t(kind === "face" ? "facesThat" : "edgesThat", { query: querySentence(t, queryWords(q), featureName) || t("everything") })}</span>
        <Count counted={counted} t={t} />
      </div>
      <QueryTests kind={kind} query={q} earlier={earlier} featureName={featureName} disabled={disabled} onChange={(select) => onChange({ ...target, select })} t={t} />
    </div>
  );
}

/**
 * A query's tests, each changed, removed or added. A nested query (`not`, `ofFace`, each branch of `any`) is edited the
 * same way inside its test, so a change anywhere in the query is one edit of the feature. `kind` is what the query
 * chooses: the faces `ofFace` tests are faces, whatever the target is.
 */
function QueryTests({
  kind,
  query: q,
  earlier,
  featureName,
  disabled,
  onChange,
  t,
}: {
  kind: "face" | "edge";
  query: TopoQuery;
  earlier: { id: string; name: string }[];
  featureName: (id: string) => string;
  disabled?: boolean;
  onChange: (next: TopoQuery) => void;
  t: T;
}) {
  const present = (Object.keys(q) as QueryTest[]).filter((k) => (q as Record<string, unknown>)[k] !== undefined);
  const addable = QUERY_TESTS[kind].filter((k) => !present.includes(k));
  const [adding, setAdding] = useState<QueryTest | "">("");
  const set = (test: QueryTest, value: unknown) => onChange(withTest(q, test, value));
  return (
    <div data-tests={kind}>
      {present.map((test) => {
        const value = <TestValue kind={kind} test={test} value={(q as Record<string, unknown>)[test]} earlier={earlier} featureName={featureName} disabled={disabled} onChange={(v) => set(test, v)} t={t} />;
        const remove = (
          <button type="button" className="btn sm" data-remove-test="" aria-label={t("removeTest", { test: t(`tests.${test}`) })} disabled={disabled} onClick={() => set(test, undefined)}>
            {t("remove")}
          </button>
        );
        // A nested query takes the whole width under its test's row.
        const nested = testShape(test) === "query" || testShape(test) === "queries";
        return nested ? (
          <div key={test} data-test={test}>
            <div className="threed-eng-row">
              <span>{t(`tests.${test}`)}</span>
              {remove}
            </div>
            {value}
          </div>
        ) : (
          <div key={test} className="threed-eng-row" data-test={test}>
            <span>{t(`tests.${test}`)}</span>
            {value}
            {remove}
          </div>
        );
      })}
      {addable.length > 0 && (
        <div className="threed-eng-row">
          <select aria-label={t("testToAdd")} value={adding} disabled={disabled} onChange={(e) => setAdding(e.target.value as QueryTest)}>
            <option value="">{t("testToAdd")}</option>
            {addable.map((k) => (
              <option key={k} value={k}>
                {t(`tests.${k}`)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn sm"
            data-add-test=""
            disabled={disabled || !adding}
            onClick={() => {
              if (!adding) return;
              set(adding, defaultTestValue(kind, adding, { earlierFeature: earlier.at(-1)?.id }));
              setAdding("");
            }}
          >
            {t("addTest")}
          </button>
        </div>
      )}
    </div>
  );
}

/** A text field that commits on Enter or when it loses focus, and shows the value it was given again when it does not parse. */
function TextValue({ value, label, disabled, parse, onCommit }: { value: string; label: string; disabled?: boolean; parse: (s: string) => unknown | null; onCommit: (v: unknown) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parse(draft);
    setDraft(null);
    if (v !== null) onCommit(v);
  };
  return (
    <input
      aria-label={label}
      value={draft ?? value}
      disabled={disabled}
      size={14}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );
}

function TestValue({
  kind,
  test,
  value,
  earlier,
  featureName,
  disabled,
  onChange,
  t,
}: {
  kind: "face" | "edge";
  test: QueryTest;
  value: unknown;
  earlier: { id: string; name: string }[];
  featureName: (id: string) => string;
  disabled?: boolean;
  onChange: (v: unknown) => void;
  t: T;
}) {
  const label = t(`tests.${test}`);
  switch (testShape(test)) {
    case "direction":
      return <TextValue value={directionText(value as Vec3)} label={label} disabled={disabled} parse={parseVector} onCommit={onChange} />;
    case "point":
      return <TextValue value={pointText(value as Vec3)} label={label} disabled={disabled} parse={parseVector} onCommit={onChange} />;
    case "box": {
      const box = value as { min: Vec3; max: Vec3 };
      return (
        <>
          <TextValue value={pointText(box.min)} label={t("boxMin")} disabled={disabled} parse={parseVector} onCommit={(v) => onChange({ ...box, min: v })} />
          <TextValue value={pointText(box.max)} label={t("boxMax")} disabled={disabled} parse={parseVector} onCommit={(v) => onChange({ ...box, max: v })} />
        </>
      );
    }
    case "range": {
      const r = (value ?? {}) as TopoRange;
      const end = (k: "min" | "max") => (
        <TextValue
          value={r[k] === undefined ? "" : String(r[k])}
          label={t(k === "min" ? "atLeast" : "atMost")}
          disabled={disabled}
          parse={(s) => (s.trim() === "" ? { none: true } : Number.isFinite(Number(s)) ? Number(s) : null)}
          onCommit={(v) => {
            const next = { ...r } as TopoRange;
            if (typeof v === "number") next[k] = v;
            else delete next[k];
            onChange(next);
          }}
        />
      );
      return (
        <>
          {end("min")}
          {end("max")}
        </>
      );
    }
    case "geometry":
      return (
        <select aria-label={label} value={String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {(kind === "face" ? FACE_GEOMETRIES : EDGE_GEOMETRIES).map((g) => (
            <option key={g} value={g}>
              {t(`geometry.${g}`)}
            </option>
          ))}
        </select>
      );
    case "feature":
      return (
        <select aria-label={label} value={String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {!earlier.some((f) => f.id === value) && <option value={String(value)}>{featureName(String(value))}</option>}
          {earlier.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      );
    case "query":
      // `not` tests what the target chooses; `ofFace` tests the faces an edge bounds.
      return (
        <div className="threed-eng-nested" data-nested={test}>
          <QueryTests kind={test === "ofFace" ? "face" : kind} query={value as TopoQuery} earlier={earlier} featureName={featureName} disabled={disabled} onChange={onChange} t={t} />
        </div>
      );
    case "queries": {
      const branches = value as TopoQuery[];
      const setBranch = (i: number, next: TopoQuery | undefined) =>
        onChange(next === undefined ? branches.filter((_, k) => k !== i) : branches.map((b, k) => (k === i ? next : b)));
      return (
        <div className="threed-eng-nested" data-nested={test}>
          {branches.map((branch, i) => (
            <div key={i} data-branch={i}>
              <div className="threed-eng-row">
                <span className="muted">{t("branch", { n: i + 1 })}</span>
                <button type="button" className="btn sm" data-remove-branch="" disabled={disabled || branches.length < 2} onClick={() => setBranch(i, undefined)}>
                  {t("removeBranch")}
                </button>
              </div>
              <QueryTests kind={kind} query={branch} earlier={earlier} featureName={featureName} disabled={disabled} onChange={(next) => setBranch(i, next)} t={t} />
            </div>
          ))}
          <button type="button" className="btn sm" data-add-branch="" disabled={disabled} onClick={() => onChange([...branches, defaultTestValue(kind, "not")])}>
            {t("addBranch")}
          </button>
        </div>
      );
    }
  }
}

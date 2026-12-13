import { MeshModifiersPanel } from "./MeshModifiersPanel";
import { PencilRuler, Download } from "lucide-react";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useContext, useMemo, useState } from "react";
import { codeParamPorts, resolveCodePath } from "@commandagi/document/graph";
import { useThreeDHost } from "./host";
import { sketchProblems } from "@commandagi/2d-core/sketch";
import type { ExternalPartRef, Feature, GenerateViaFeature, PcbTraceFeature, PlatedHoleFeature } from "@commandagi/3d-core/types";
import { planarMateOf, unheldComponents } from "@commandagi/3d-core/planar-mate";
import { documentPlane, resolveDatumPlanes } from "@commandagi/3d-core/datum-planes";
import {
  type RealisedNet,
  danglingBindings,
  netOfPad,
  padsAreConnected,
  strandedBindings,
  unboundEndpoints,
} from "@commandagi/3d-core/binding";
import { documentPads, padProducer } from "@commandagi/3d-core/terminals";
import { COPPER_CONDUCTIVITY_S_PER_M } from "@commandagi/3d-core/conductor";
import { useTranslations } from "../../messages";
import { CodeSourceBanners } from "@commandagi/appkit-ui";
import { LiveSchemaForm, type JsonSchema } from "@commandagi/appkit-ui/operations";
import { FieldRow, NumberField } from "@commandagi/appkit-ui/studio/creative";
import { effectiveBodyMeta } from "../model/body-meta";
import { featureInspector, INSPECTOR_PREFIX } from "../../operations";
import { ThreeDPanelOptions, useFeatureNumberEntry, usePickContext } from "./declaredOperations";
import { NumberEntryContext } from "@commandagi/appkit-ui/operations";
import { SelectorEditor } from "./SelectorEditor";

export function PropertiesPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const selectedFeature = useStore((s) => s.selectedFeature);
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const partLoadIssues = useStore((s) => s.partLoadIssues);

  const selectedBody = useStore((s) => s.selectedBody);
  const openExportModal = useStore((s) => s.openExportModal);
  const requestNewSheet = useStore((s) => s.requestNewSheet);
  const hasGeometry = (rebuildResult?.bodies.length ?? 0) > 0;

  const feature = selectedFeature ? doc.features[selectedFeature] : undefined;
  const selectedName = selectedBody
    ? (effectiveBodyMeta(doc, rebuildResult)[selectedBody]?.name ?? t("export.defaultSelectionName"))
    : null;

  return (
    <Section id="properties" title={t("sectionTitle")} defaultOpen={true}>
      <div className="threed-export-actions">
        <button
          type="button"
          disabled={!hasGeometry}
          title={
            selectedName
              ? t("export.drawingTitle", { name: selectedName })
              : t("export.drawingTitleGeneric")
          }
          onClick={requestNewSheet}
        >
          <PencilRuler size={14} /> {t("export.drawingButton")}
        </button>
        <button
          type="button"
          disabled={!hasGeometry}
          title={
            selectedName
              ? t("export.exportTitle", { name: selectedName })
              : t("export.exportTitleGeneric")
          }
          onClick={() => openExportModal("model", "selected")}
        >
          <Download size={14} /> {t("export.exportButton")}
        </button>
      </div>
      <CodeBlockedNotice />
      {!feature ? (
        <div className="hintline">{t("emptyHint")}</div>
      ) : feature.declaredBy ? (
        <DeclaredFeature feature={feature} error={rebuildResult?.errors[feature.id]} />
      ) : (
        <FeatureForm
          feature={feature}
          error={
            partLoadIssues[feature.id]?.severity === "error"
              ? partLoadIssues[feature.id]?.message
              : rebuildResult?.errors[feature.id]
          }
          warning={
            partLoadIssues[feature.id]?.severity === "warning"
              ? partLoadIssues[feature.id]?.message
              : undefined
          }
        />
      )}
    </Section>
  );
}

/** The file a code part names, as a project path (it is relative to the part's document). */
function codePath(documentPath: string, source: string): string {
  return resolveCodePath(documentPath, source);
}

/** "Edit the code": open a code part's file beside this pane. */
function EditTheCode({ source }: { source: string }) {
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const host = useThreeDHost();
  if (!host.onOpenPart) return null;
  return (
    <button type="button" data-edit-code={source} onClick={() => host.onOpenPart?.(codePath(host.fileId, source))}>
      {t("code.editTheCode")}
    </button>
  );
}

/** An edit the store refused because it would have changed a code part's features. */
function CodeBlockedNotice() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const host = useThreeDHost();
  const blocked = useStore((s) => s.codeBlocked);
  const dismiss = useStore((s) => s.dismissCodeBlocked);
  // A document in code says its refusals in the editor's code banners; its code parts say theirs here.
  const inCode = useStore((s) => !!s.codeSource && !s.codeSource.declared);
  if (!blocked || (blocked.reason && inCode)) return null;
  const source = blocked.sources[0];
  return (
    <CodeSourceBanners
      file={null}
      problem={null}
      blocked={blocked.reason ?? t("code.changes", { names: blocked.names.slice(0, 3).join(", ") + (blocked.names.length > 3 ? ", …" : ""), file: blocked.sources.join(", ") })}
      onOpen={source && host.onOpenPart ? () => host.onOpenPart?.(codePath(host.fileId, source)) : undefined}
      onDismissBlocked={dismiss}
    />
  );
}

/**
 * A FEATURE A CODE PART DECLARED — read-only here: its fields are shown and cannot be changed (they are the file's), and
 * "edit the code" opens the file. The part's block (its result, which has the code feature's id) also shows the
 * parameters the file declares as fields: changing one runs the file again with it (`setCodeInputs`).
 */
function DeclaredFeature({ feature, error }: { feature: Feature; error?: string }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const code = feature.declaredBy!;
  const codeRun = useStore((s) => s.codeRun);
  const setCodeInputs = useStore((s) => s.setCodeInputs);
  const block = feature.id === code.id;
  // A part its file can take edits for (a 3D document in JSX) is edited like any feature; each edit is written there.
  const writable = useStore((s) => !!s.codeSource?.writes?.(code.source));
  const params = block ? codeParamPorts(codeRun?.paramsOf?.(code.source)) : [];
  const inputs = code.inputs ?? {};
  const [running, setRunning] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const set = (id: string, value: unknown) => {
    setRunning(id);
    setRunError(null);
    void setCodeInputs(code.id, { ...inputs, [id]: value })
      .catch((e) => setRunError(e instanceof Error ? e.message : String(e)))
      .finally(() => setRunning(null));
  };
  return (
    <div className="threed-declared-part" data-declared-by={code.source} {...(writable ? { "data-writes-code": "" } : {})}>
      <div className="hintline" style={{ marginBottom: 6 }}>
        {t(writable ? "code.declaredWritable" : "code.declared", { file: code.source })}
      </div>
      <div className="row" style={{ marginBottom: 6 }}>
        <EditTheCode source={code.source} />
      </div>
      {params.length > 0 && (
        <>
          <div className="tree-group-label">{t("code.parameters")}</div>
          {params.map((p) => {
            const value = inputs[p.id] ?? p.default;
            const label = p.unit ? `${p.label ?? p.id} (${p.unit})` : (p.label ?? p.id);
            return (
              <label className="field" key={p.id} data-code-param={p.id}>
                <span>{label}</span>
                {p.type === "boolean" ? (
                  <input type="checkbox" checked={!!value} disabled={running !== null} onChange={(e) => set(p.id, e.target.checked)} />
                ) : (
                  <input
                    type={p.type === "number" ? "number" : "text"}
                    defaultValue={String(value ?? "")}
                    key={`${p.id}:${String(value)}`}
                    min={p.min}
                    max={p.max}
                    step={p.step}
                    disabled={running !== null}
                    onBlur={(e) => {
                      const raw = e.target.value;
                      const next = p.type === "number" ? Number(raw) : raw;
                      if (p.type === "number" && !Number.isFinite(next)) return;
                      if (next !== value) set(p.id, next);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                  />
                )}
              </label>
            );
          })}
          {runError && (
            <div className="row" style={{ marginTop: 6 }}>
              <span className="badge bad">{runError}</span>
            </div>
          )}
        </>
      )}
      <fieldset disabled={!writable} className="threed-declared" style={{ border: 0, padding: 0, margin: 0, opacity: writable ? 1 : 0.7 }}>
        <FeatureForm feature={feature} error={error} disabled={!writable} />
      </fieldset>
    </div>
  );
}


const ROOT = "editors.3d-design";

/** The feature's fields a schema names, as the file holds them. */
function fieldsOf(feature: Feature, schema: JsonSchema): Record<string, unknown> {
  const all = feature as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.keys(schema.properties ?? {}).flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])));
}

/**
 * THE INSPECTOR OF ONE FEATURE. Its fields are drawn from the feature's schema, the one its operation's panel reads
 * (`featureInspector`): the units, the bounds, the conditions and the picks are the declaration's, and a value the SDK
 * would refuse is refused at its field with the SDK's sentence. Each field is written into the document when its
 * change is complete (LiveSchemaForm); there is no Apply. What follows the form only reports (a sketch's solve, a
 * conductor's net) or goes through a door of its own (a component held on a plane, a mesh's modifiers).
 */
export function FeatureForm({
  feature,
  error,
  warning,
  disabled,
}: {
  feature: Feature;
  error?: string;
  warning?: string;
  /** The feature is a code file's and the file takes no edit here. */
  disabled?: boolean;
}) {
  const useStore = useDocumentStore();
  const pick = usePickContext({ inspecting: true });
  const inspector = featureInspector(feature.type);
  const write = (patch: Record<string, unknown>) => useStore.getState().updateFeature(feature.id, patch as Partial<Feature>);
  const entry = useFeatureNumberEntry(feature.id);
  const { expressions } = useContext(ThreeDPanelOptions);

  return (
    <NumberEntryContext.Provider value={expressions ? entry : null}>
    <div data-inspector={feature.type}>
      {inspector && (
        <LiveSchemaForm
          key={`${feature.id}:base`}
          schema={inspector.base}
          value={fieldsOf(feature, inspector.base)}
          onCommit={write}
          labels={{ root: ROOT, prefix: INSPECTOR_PREFIX, fields: "params" }}
          disabled={disabled}
        />
      )}
      {inspector?.params && (
        <LiveSchemaForm
          key={feature.id}
          schema={inspector.params}
          value={fieldsOf(feature, inspector.params)}
          onCommit={write}
          pick={pick}
          labels={{ root: ROOT, prefix: inspector.prefix, fields: "params" }}
          disabled={disabled}
        />
      )}
      <SelectorEditor feature={feature} disabled={disabled} />
      <Report feature={feature} />
      <MeshModifiersPanel feature={feature} />

      {error && (
        <div className="row" style={{ marginTop: 6 }}>
          <span className="badge bad">{error}</span>
        </div>
      )}
      {warning && (
        <div className="row" style={{ marginTop: 6 }}>
          <span className="badge warn">{warning}</span>
        </div>
      )}
    </div>
    </NumberEntryContext.Provider>
  );
}

/** What the inspector says of a feature beside its fields. */
function Report({ feature }: { feature: Feature }) {
  switch (feature.type) {
    case "sketch":
      return <SketchInfo featureId={feature.id} feature={feature} />;
    case "externalPart":
      return <PlacedComponent feature={feature} />;
    case "pcbTrace":
    case "generateVia":
    case "platedHole":
      return <ConductorReport feature={feature} />;
    default:
      return null;
  }
}

/**
 * A PLACED COMPONENT, AND THE PLANE THAT HOLDS IT.
 *
 * When a planar assembly constraint holds this part, its `placement` is DERIVED and these three
 * numbers are the whole of what anything — a drag, the autoplacer, this panel — may write. So the
 * fields below go through `dragComponentInPlane`, the same door the gizmo drag routes to, rather
 * than through the generic `update` that patches a feature: patching `placement` here would be the
 * exact failure `unheldComponents` reports, with the part snapping back on the next rebuild.
 *
 * A component with no constraint is an ordinary free placement, and says so.
 */
/** One number of a planar mate: shown as it is held, written through the mate's door when its change is complete. */
function MateField({ label, value, step, onCommit }: { label: string; value: number; step: number; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  return (
    <FieldRow label={label}>
      <NumberField
        aria-label={label}
        value={draft ?? value}
        step={step}
        width={72}
        onChange={setDraft}
        onCommit={(n) => {
          setDraft(null);
          onCommit(n);
        }}
      />
    </FieldRow>
  );
}

function PlacedComponent({ feature }: { feature: ExternalPartRef }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const doc = useStore((s) => s.doc);
  const drag = useStore((s) => s.dragComponentInPlane);
  const hold = useStore((s) => s.holdComponentOnPlane);
  const release = useStore((s) => s.releaseComponent);
  const mate = planarMateOf(doc, feature.id);
  // EVERY plane this document has, resolved the ONE way — a datum-plane FEATURE that has never been
  // through a kernel rebuild is still a plane, and reading `doc.planes` alone would offer only the
  // ones that had. Sorted by name so the list is stable across renders.
  const planes = useMemo(
    () =>
      [...resolveDatumPlanes(doc).values(), ...Object.values(doc.planes ?? {})]
        .filter((plane, i, all) => all.findIndex((p) => p.id === plane.id) === i)
        .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)),
    [doc],
  );
  const unheld = useMemo(
    () => unheldComponents(doc).filter((u) => u.component === feature.id),
    [doc, feature.id],
  );

  if (!mate) {
    // ESTABLISHING the plane of reference is a gesture too, and it had no surface: every door below
    // it — the gizmo branch, the live drag, these three fields — is reachable only from a document
    // that already carries a mate, and nothing in this editor could create one. A 3D document on its own
    // has datum planes and placed parts, which is the whole precondition.
    return (
      <>
        <div className="hintline">{t("planar.free")}</div>
        {planes.length === 0 ? (
          <div className="hintline">{t("planar.holdNone")}</div>
        ) : (
          <label className="field">
            <span>{t("planar.hold")}</span>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) hold(feature.id, e.target.value);
              }}
            >
              <option value="">{t("planar.holdPick")}</option>
              {planes.map((plane) => (
                <option key={plane.id} value={plane.id}>
                  {plane.name || plane.id}
                </option>
              ))}
            </select>
          </label>
        )}
      </>
    );
  }
  return (
    <>
      <label className="field">
        <span>{t("planar.plane")}</span>
        <span className="hintline">{documentPlane(doc, mate.plane)?.name ?? mate.plane}</span>
      </label>
      <MateField label={t("planar.u")} value={mate.u} step={0.05} onCommit={(n) => drag(feature.id, { u: n })} />
      <MateField label={t("planar.v")} value={mate.v} step={0.05} onCommit={(n) => drag(feature.id, { v: n })} />
      <MateField label={t("planar.rotation")} value={mate.rotationDeg} step={15} onCommit={(n) => drag(feature.id, { rotationDeg: n })} />
      <label className="field">
        <span>{t("planar.side")}</span>
        <span className="hintline">{mate.side === 1 ? t("planar.top") : t("planar.bottom")}</span>
      </label>
      {unheld.map((u) => (
        <div key={u.kind} className="hintline warn">
          {u.detail}
        </div>
      ))}
      <button type="button" className="btn sm" onClick={() => release(feature.id)}>
        {t("planar.release")}
      </button>
    </>
  );
}
/**
 * A CONDUCTOR'S PROPERTIES, AND THE REALISED CONNECTIVITY IT PARTICIPATES IN.
 *
 * The netlist shown here is `realisedNets` — the connected component of the BINDING graph, with no
 * coincidence test anywhere. It is deliberately only the REALISED half: the ratsnest and DRC are the
 * DIFFERENCE between this and the schematic's authored intent, they are derived and never stored, and
 * they belong to whichever surface shows them (W7/W8/W12), not to a properties panel.
 *
 * DANGLING, STRANDED and UNBOUND are surfaced rather than swallowed, because each is a design that
 * still evaluates and quietly means something other than what it says: a binding whose PAD was
 * deleted, a binding whose POINT the run no longer passes through, and a run that ends in mid-air.
 */
function ConductorReport({ feature }: { feature: PcbTraceFeature | GenerateViaFeature | PlatedHoleFeature }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const doc = useStore((s) => s.doc);

  const report = useMemo(() => {
    // A malformed producer anywhere makes the pad census refuse by name; that is the honest answer
    // for a netlist, and showing it beats showing a netlist computed from half a document.
    try {
      const own = documentPads(doc).filter((p) => p.producer === feature.id);
      const bound = feature.type === "pcbTrace" ? (feature.bindings ?? []) : [];
      // The pads this conductor's copper reaches: the ones it PRODUCES (a barrel's own) plus the ones
      // it is BOUND to. Both are declared; nothing here measures a distance.
      const reached = [...own.map((p) => p.id), ...bound.map((b) => b.pad)];
      const nets = reached.map((id) => netOfPad(doc, id)).filter((n): n is RealisedNet => !!n);
      const ids = [...new Set(nets.map((n) => n.id))];
      // The members of those nets, each labelled by the PRODUCER its id names — read out of the id
      // itself, so a pad whose producer has since been deleted still says whose it was.
      const members = [...new Set(nets.flatMap((n) => n.pads))]
        .filter((id) => !reached.includes(id))
        .map((id) => `${id} (${doc.features[padProducer(id)]?.name ?? padProducer(id)})`);
      return {
        nets: ids,
        members,
        // END TO END: are the two ends of this run actually one net? A run bound at both ends whose
        // ends are on DIFFERENT nets is a run with a break in the middle of it.
        joined:
          reached.length >= 2 ? padsAreConnected(doc, reached[0]!, reached[reached.length - 1]!) : null,
        iacs:
          Math.abs(feature.conductor.conductivitySPerM - COPPER_CONDUCTIVITY_S_PER_M) <
          COPPER_CONDUCTIVITY_S_PER_M * 1e-9,
        dangling: danglingBindings(doc).filter((b) => b.trace === feature.id),
        stranded: strandedBindings(doc).filter((b) => b.trace === feature.id),
        unbound: unboundEndpoints(doc).filter((b) => b.trace === feature.id),
        error: null as string | null,
      };
    } catch (err) {
      return {
        nets: [],
        members: [],
        joined: null,
        iacs: false,
        dangling: [],
        stranded: [],
        unbound: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [doc, feature.id]);

  return (
    <>
      <label className="field">
        <span>{t("conductor.layer")}</span>
        <span className="hintline">
          {feature.type === "pcbTrace"
            ? feature.layer.name
            : feature.layers.map((l) => l.name).join(" → ")}
        </span>
      </label>
      <label className="field">
        <span>{t("conductor.thickness")}</span>
        <span className="hintline">{feature.conductor.finishedThicknessMm.toFixed(4)} mm</span>
      </label>
      <label className="field">
        <span>{t("conductor.conductivity")}</span>
        <span className="hintline">
          {feature.conductor.conductivitySPerM.toExponential(3)} S/m
          {report.iacs ? ` — ${t("conductor.iacs")}` : ""}
        </span>
      </label>

      <div className="hintline" style={{ marginTop: 8 }}>
        {t("conductor.realised")}
      </div>
      {report.error ? (
        <div className="row">
          <span className="badge bad">{report.error}</span>
        </div>
      ) : (
        <>
          <label className="field">
            <span>{t("conductor.net")}</span>
            <span className="hintline">
              {report.nets.length ? report.nets.join(", ") : t("conductor.noNet")}
            </span>
          </label>
          {report.members.length ? (
            <label className="field">
              <span>{t("conductor.alsoOnNet")}</span>
              <span className="hintline">{report.members.join(", ")}</span>
            </label>
          ) : null}
          {report.joined === false ? (
            <div className="row">
              <span className="badge warn">{t("conductor.notJoined")}</span>
            </div>
          ) : null}
          {report.unbound.map((b) => (
            <div className="row" key={`u:${b.point}`}>
              <span className="badge warn">{t("conductor.unbound", { point: b.point })}</span>
            </div>
          ))}
          {report.dangling.map((b) => (
            <div className="row" key={`d:${b.point}`}>
              <span className="badge bad">{t("conductor.dangling", { pad: b.pad })}</span>
            </div>
          ))}
          {report.stranded.map((b) => (
            <div className="row" key={`s:${b.point}`}>
              <span className="badge bad">{t("conductor.stranded", { point: b.point })}</span>
            </div>
          ))}
        </>
      )}
    </>
  );
}

function SketchInfo({
  featureId,
  feature,
}: {
  featureId: string;
  feature: Extract<Feature, { type: "sketch" }>;
}) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.propertiesPanel");
  const rebuildResult = useStore((s) => s.rebuildResult);
  const sk = feature.sketch;

  const pointCount = sk.points ? Object.keys(sk.points).length : 0;
  const segmentCount = sk.segments ? Object.keys(sk.segments).length : 0;
  const constraintCount = sk.constraints ? Object.keys(sk.constraints).length : 0;

  const built = rebuildResult?.sketches.get(featureId);
  const solveStatus = built?.sketch.solveStatus;
  const regionCount = built?.regions?.length ?? 0;
  const solve = built?.solve;
  // STRUCTURE before solvability: dangling ids, operands of the wrong type, a tangent between two lines.
  // graphics' validator names each one as a sentence; none of them needs a solver to find.
  const problems = useMemo(() => sketchProblems(sk), [sk]);
  const tc = useTranslations("editors.3d-design.sketchToolbar");
  const constraintList = (ids: readonly string[]): string =>
    new Intl.ListFormat(undefined, { type: "conjunction" }).format(
      ids.flatMap((id) => {
        const c = sk.constraints[id];
        return c
          ? [
              tc("status.constraintRef", {
                label: tc(`constraints.${c.kind}.label`),
                n: sk.constraintOrder.indexOf(id) + 1,
              }),
            ]
          : [];
      }),
    );

  let badgeClass = "badge";
  if (solveStatus === "ok") badgeClass = "badge good";
  else if (solveStatus === "under") badgeClass = "badge warn";
  else if (solveStatus === "over" || solveStatus === "inconsistent") badgeClass = "badge bad";

  return (
    <>
      <div className="hintline">{t("sketchInfo.points", { count: pointCount })}</div>
      <div className="hintline">{t("sketchInfo.segments", { count: segmentCount })}</div>
      <div className="hintline">{t("sketchInfo.constraints", { count: constraintCount })}</div>
      <div className="hintline">{t("sketchInfo.regions", { count: regionCount })}</div>
      {solveStatus && (
        <div className="row" style={{ marginTop: 4 }}>
          <span className={badgeClass}>{t(`sketchInfo.solveStatus.${solveStatus}`)}</span>
        </div>
      )}
      {solveStatus === "ok" && <div className="hintline">{t("sketchInfo.fullyDefined")}</div>}
      {solveStatus === "under" && sk.dof != null && (
        <div className="hintline">{t("sketchInfo.free", { count: sk.dof })}</div>
      )}
      {solve && solve.conflicting.length > 0 && (
        <div className="hintline">{t("sketchInfo.conflicting", { list: constraintList(solve.conflicting) })}</div>
      )}
      {solve && solve.redundant.length > 0 && (
        <div className="hintline">{t("sketchInfo.redundant", { list: constraintList(solve.redundant) })}</div>
      )}
      {problems.length > 0 && (
        <>
          <div className="hintline">{t("sketchInfo.problems", { count: problems.length })}</div>
          {problems.map((p) => (
            <div key={p} className="hintline">
              {p}
            </div>
          ))}
        </>
      )}
    </>
  );
}

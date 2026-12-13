// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import { useEffect, useState, useSyncExternalStore } from "react";
import { fmtQuantity, numberNotation, onEditorSettings } from "@commandagi/appkit-ui/host";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { buildRequest } from "../store/hostBridge";
import { useTranslations } from "../../messages";
import type { ShapeHandle } from "../kernel/occ/api";
import type { RebuildResult } from "../model/rebuild";
import {
  massProperties,
  distanceBetween,
  angleBetween,
  findInterferences,
  minClearance,
  faceAngle,
  modelStats,
} from "../model/measure";
import { bodyMass } from "@commandagi/3d-core/engineering";
import { useSearchPathMaterials } from "./useSearchPathMaterials";

/**
 * Inspect / measure: mass properties of the selected body, and the distance /
 * angle between two selected faces or edges. All reads go straight to the OCC
 * kernel via the current rebuild result.
 */
export function MeasurePanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.measurePanel");
  const te = useTranslations("editors.3d-design.engineeringPanel");
  // A change of `workbench.numberNotation` writes every value again; `fmt` reads it.
  useSyncExternalStore(onEditorSettings, numberNotation);
  const result = useStore((s) => s.rebuildResult);
  const doc = useStore((s) => s.doc);
  const selectedBody = useStore((s) => s.selectedBody);
  const selFaces = useStore((s) => s.selFaces);
  const selEdges = useStore((s) => s.selEdges);
  const [interf, setInterf] = useState<{ a: string; b: string; volume: number }[] | null>(null);
  const served = useServedMeasure(result, doc, selFaces, selEdges);
  // A measure reads the exact build of the document on screen, never a body drawn before its build
  // (`@commandagi/3d-core/result-contract`): a provisional or a last good body would measure what it was, not what it is.
  const exact = useStore((s) => s.exactFor({ product: "mass" }).ok);
  // A body's mass is its volume × the density of its engineering material, read from the tables along the
  // document's search path (docs/engineering.md § a material is a grade): the render material says no density.
  const tables = useSearchPathMaterials(doc.id);

  // Resolves a body's display name: the user's own (possibly renamed) body name if set,
  // otherwise a translated fallback ("Body {number}") built from its position in the list.
  // Defined here (closing over `t`) rather than as a module-level helper taking `t` as a
  // parameter, so check-catalog-freshness.mjs's static resolver can still see the key.
  const bodyName = (r: RebuildResult, docRef: typeof doc, id: string): string => {
    const meta = docRef.bodyMeta?.[id];
    if (meta?.name) return meta.name;
    const idx = r.bodies.findIndex((b) => b.id === id);
    return t("interference.bodyFallback", { number: idx + 1 });
  };

  if (!result || !exact) {
    return (
      <Section id="measure" title={t("title")} defaultOpen={false}>
        <div className="hintline">{result ? t("notExact") : t("kernelNotReady")}</div>
      </Section>
    );
  }

  const body = selectedBody ? result.bodies.find((b) => b.id === selectedBody) : null;
  const mp = body ? massProperties(result.occ, body.shape) : null;

  // The selected body's mass: its weighed mass, or volume × its grade's density; "No grade" without either.
  const massOf = (b: { id: string; featureIds: readonly string[] }, volume: number) => bodyMass(doc, { id: b.id, featureIds: b.featureIds, mass: { volume } }, tables);
  const weighed = body && mp?.volume != null ? massOf(body, mp.volume) : null;
  const selectedMass = weighed && "grams" in weighed ? weighed.grams : null;
  const gradeText = !weighed
    ? "—"
    : "grams" in weighed
      ? weighed.from === "declared"
        ? weighed.source
        : `${weighed.material} (${fmt(weighed.densityGCm3)} g/cm³)`
      : te("noMaterial");

  // Whole-model overview, summarizing every body (shown when there is ≥1 body).
  const stats =
    result.bodies.length > 0
      ? modelStats(
          result.occ,
          result.bodies.map((b) => b.shape),
        )
      : null;

  // Assembly totals: mass = Σ each body's mass; combined center of mass = mass-weighted mean. A body
  // that cannot be measured, or has no grade, makes both unknown ("—"), never a smaller total that looks measured.
  let totalMass: number | null = 0;
  const comAccum: [number, number, number] = [0, 0, 0];
  for (const b of result.bodies) {
    const p = massProperties(result.occ, b.shape);
    if (p.volume == null || p.centerOfMass == null || totalMass == null) {
      totalMass = null;
      continue;
    }
    const w = massOf(b, p.volume);
    if (!("grams" in w)) {
      totalMass = null;
      continue;
    }
    const m = w.grams;
    totalMass += m;
    comAccum[0] += p.centerOfMass[0] * m;
    comAccum[1] += p.centerOfMass[1] * m;
    comAccum[2] += p.centerOfMass[2] * m;
  }
  const totalCom: [number, number, number] | null =
    totalMass != null && totalMass > 0
      ? [comAccum[0] / totalMass, comAccum[1] / totalMass, comAccum[2] / totalMass]
      : null;

  // Collect up to two selected sub-shapes (faces then edges) for distance/angle.
  const subs: { handle: ShapeHandle; kind: "face" | "edge" }[] = [];
  for (const s of selFaces) {
    const h = faceHandle(result, s.bodyId, s.faceIndex);
    if (h != null) subs.push({ handle: h, kind: "face" });
  }
  for (const s of selEdges) {
    const h = edgeHandle(result, s.bodyId, s.edgeIndex);
    if (h != null) subs.push({ handle: h, kind: "edge" });
  }
  // What the observation cannot answer exactly (a curved face's nearest point or angle) the 3D service measures
  // (`useServedMeasure`): shown when it answers, "…" while it is asked.
  const dist =
    (subs.length >= 2 ? distanceBetween(result.occ, subs[0].handle, subs[1].handle) : null) ??
    served?.distance ??
    null;
  const angle =
    (subs.length >= 2 && subs[0].kind === "face" && subs[1].kind === "face"
      ? angleBetween(result.occ, subs[0].handle, subs[1].handle)
      : null) ??
    served?.angle ??
    null;

  // Minimum clearance (closest-approach distance) between exactly two selected
  // faces, which may belong to different bodies.
  let clearance: { distance: number } | null = null;
  let faceAngleDeg: number | null = null;
  if (selFaces.length === 2) {
    const fa = faceHandle(result, selFaces[0].bodyId, selFaces[0].faceIndex);
    const fb = faceHandle(result, selFaces[1].bodyId, selFaces[1].faceIndex);
    if (fa != null && fb != null) {
      clearance =
        minClearance(result.occ, fa, fb) ??
        (served?.clearance != null ? { distance: served.clearance } : null);
      faceAngleDeg = faceAngle(result.occ, fa, fb);
    }
  }

  return (
    <Section id="measure" title={t("title")} defaultOpen={false}>
      {stats && (
        <>
          <div className="section-title" style={{ padding: 0, border: "none" }}>
            {t("modelSectionTitle")}
          </div>
          <Row label={t("rows.bodies")} value={`${stats.bodyCount}`} />
          <Row label={t("rows.totalVolume")} value={`${fmt(stats.totalVolume)} mm³`} />
          <Row label={t("rows.totalArea")} value={`${fmt(stats.totalArea)} mm²`} />
          <Row label={t("rows.totalMass")} value={mass(totalMass)} />
          <Row label={t("rows.centerOfMass")} value={vec(totalCom)} />
          <div style={{ height: 10 }} />
        </>
      )}

      <div className="hintline">{t("hints.measureHint")}</div>

      {mp ? (
        <>
          <Row label={t("rows.volume")} value={`${fmt(mp.volume)} mm³`} />
          <Row label={t("rows.material")} value={gradeText} />
          <Row label={t("rows.mass")} value={selectedMass != null ? mass(selectedMass) : te("massUnknown")} />
          <Row label={t("rows.surfaceArea")} value={`${fmt(mp.surfaceArea)} mm²`} />
          <Row label={t("rows.centerOfMass")} value={vec(mp.centerOfMass)} />
          <Row
            label={t("rows.boundingBox")}
            value={`${fmt(mp.bbox?.size[0])} × ${fmt(mp.bbox?.size[1])} × ${fmt(mp.bbox?.size[2])} mm`}
          />
          <Row label={t("rows.bboxDiagonal")} value={`${fmt(mp.bbox?.diagonal)} mm`} />
          <Row label={t("rows.bboxMin")} value={vec(mp.bbox?.min)} />
          <Row label={t("rows.bboxMax")} value={vec(mp.bbox?.max)} />
        </>
      ) : (
        <div className="hintline">{t("hints.selectBody")}</div>
      )}

      <div style={{ height: 8 }} />
      {subs.length < 2 ? (
        <div className="hintline">
          {subs.length === 1 ? t("hints.oneEntitySelected") : t("hints.noEntitiesSelected")}
        </div>
      ) : (
        <>
          <Row
            label={t("rows.distance")}
            value={dist != null ? `${fmt(dist)} mm` : served?.pending ? "…" : "—"}
            title={served?.error}
          />
          {angle != null && <Row label={t("rows.angle")} value={`${fmt((angle * 180) / Math.PI)}°`} />}
          {clearance != null && (
            <Row label={t("rows.minClearance")} value={`${fmt(clearance.distance)} mm`} />
          )}
          {faceAngleDeg != null && <Row label={t("rows.faceAngle")} value={`${fmt(faceAngleDeg)}°`} />}
        </>
      )}

      <div style={{ height: 10 }} />
      <div className="section-title" style={{ padding: 0, border: "none" }}>
        {t("interference.sectionTitle")}
      </div>
      <button
        disabled={(result.bodies.length ?? 0) < 2}
        onClick={() => setInterf(findInterferences(result.occ, result.bodies))}
        style={{ marginTop: 4 }}
      >
        {t("interference.checkButton", { count: result.bodies.length })}
      </button>
      {interf != null &&
        (interf.length === 0 ? (
          <div className="hintline" style={{ color: "var(--good)" }}>
            {t("hints.noInterference")}
          </div>
        ) : (
          interf.map((p, i) => (
            <Row
              key={i}
              label={`${bodyName(result, doc, p.a)} ∩ ${bodyName(result, doc, p.b)}`}
              value={`${fmt(p.volume)} mm³`}
            />
          ))
        ))}
    </Section>
  );
}

function Row({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <label className="field" title={title}>
      {label}
      <span style={{ fontFamily: "var(--mono)", color: "var(--text)" }}>{value}</span>
    </label>
  );
}

/** A measured value in the person's notation (`workbench.numberNotation`, engineering by default); "—" for a value
 * that was not measured (null) or is not a number. */
function fmt(n: number | null | undefined): string {
  return fmtQuantity(n);
}
function vec(v: [number, number, number] | null | undefined): string {
  if (!v) return "—";
  return `${fmtQuantity(v[0])}, ${fmtQuantity(v[1])}, ${fmtQuantity(v[2])}`;
}
function mass(g: number | null): string {
  if (g == null || !Number.isFinite(g)) return "—";
  return g >= 1000 ? `${fmtQuantity(g / 1000)} kg` : `${fmtQuantity(g)} g`;
}

function faceHandle(r: RebuildResult, bodyId: string, index: number): ShapeHandle | null {
  const body = r.bodies.find((b) => b.id === bodyId);
  if (!body) return null;
  return r.occ.getFaces(body.shape)[index] ?? null;
}
function edgeHandle(r: RebuildResult, bodyId: string, index: number): ShapeHandle | null {
  const body = r.bodies.find((b) => b.id === bodyId);
  if (!body) return null;
  return r.occ.getEdges(body.shape)[index] ?? null;
}

/** An entity as the 3D service addresses it: body id + index (`eval/src/kernel-ops.ts` `EntityRef`). */
type EntityRef = { body: string; kind: "face" | "edge"; index: number };

/**
 * The measurements the observation payload refuses rather than approximates (`kernel/occ/payload.ts`), asked of the
 * 3D service through the host's named operation for the first two selected faces/edges: the exact minimum distance
 * (its closest points, which is also the clearance) and, between two faces, the angle. Null when there is nothing to
 * ask or no service; `pending` while it is asked; `error` (the service's sentence) when it refused.
 */
function useServedMeasure(
  result: RebuildResult | null,
  doc: unknown,
  selFaces: { bodyId: string; faceIndex: number }[],
  selEdges: { bodyId: string; edgeIndex: number }[],
): { pending?: boolean; error?: string; distance?: number | null; angle?: number | null; clearance?: number | null } | null {
  const useStore = useDocumentStore();
  const refs: EntityRef[] = [
    ...selFaces.map((s) => ({ body: s.bodyId, kind: "face" as const, index: s.faceIndex })),
    ...selEdges.map((s) => ({ body: s.bodyId, kind: "edge" as const, index: s.edgeIndex })),
  ].slice(0, 2);
  // Asked only when the payload refused one of them: what it answers exactly is not a round trip.
  const handles = result
    ? refs.map((r) => (r.kind === "face" ? faceHandle(result, r.body, r.index) : edgeHandle(result, r.body, r.index)))
    : [];
  const refused =
    !!result &&
    handles.length === 2 &&
    handles.every((h) => h != null) &&
    (distanceBetween(result.occ, handles[0]!, handles[1]!) == null ||
      (refs[0]!.kind === "face" &&
        refs[1]!.kind === "face" &&
        (angleBetween(result.occ, handles[0]!, handles[1]!) == null || minClearance(result.occ, handles[0]!, handles[1]!) == null)));
  const key = refused ? JSON.stringify(refs) : null;
  const [out, setOut] = useState<{ key: string; result: RebuildResult; value: ReturnType<typeof useServedMeasure> } | null>(null);
  useEffect(() => {
    const host = useStore.hostBridge.get();
    const op = host?.op;
    if (!op || !key || !result) return;
    const [a, b] = JSON.parse(key) as EntityRef[];
    const controller = new AbortController();
    // Both on one build (the service's `measures`). The door's own `op` field named the operation and, until
    // 2026-10-13, also the quantity: the service read "measure" as the quantity and answered nothing.
    const faces = a!.kind === "face" && b!.kind === "face";
    const measures = [{ quantity: "closest", a, b }, ...(faces ? [{ quantity: "angle", a, b }] : [])];
    setOut({ key, result, value: { pending: true } });
    // An assembly's placed files go with it (`buildRequest`): its linked parts measure as the editor shows them.
    (buildRequest(host, doc).then((request) => op("measure", { ...request, measures }, controller.signal)) as Promise<{ results: { value?: number; points?: { a: [number, number, number]; b: [number, number, number] } }[] }>).then(
      ({ results: [closest, angle] }) => {
        if (controller.signal.aborted) return;
        const p = closest?.points;
        const d = p ? Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1], p.b[2] - p.a[2]) : null;
        setOut({ key, result, value: { distance: d, clearance: d, angle: angle?.value ?? null } });
      },
      (e) => {
        if (!controller.signal.aborted) setOut({ key, result, value: { error: e instanceof Error ? e.message : String(e) } });
      },
    );
    return () => controller.abort();
  }, [key, result, doc]);
  return out && out.key === key && out.result === result ? out.value : null;
}

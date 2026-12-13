"use client";
import { expandedBody } from "../model/instances";
import { useEffect, useState } from "react";
import { LiveSchemaForm, type JsonSchema } from "@commandagi/appkit-ui/operations";
import { FieldRow } from "@commandagi/appkit-ui/studio/creative";
import type { DrawingSheet, DrawingViewName, DrawingViewSpec } from "@commandagi/3d-core/drawing-sheet";
import type { Annotation, Anchor } from "@commandagi/3d-core/annotations";
import { midpoint } from "@commandagi/3d-core/annotations";
import { newId } from "@commandagi/3d-core/ids";
import type { TopoRef } from "@commandagi/3d-core/types";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import { AddIcon, IconButton, Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { DRAWING_SHEET_LABELS, DRAWING_TITLE_LABELS, SHEET_SCHEMA, TITLE_SCHEMA } from "../../panel-forms";
import { freeId, useDrawingSheets } from "./drawingSheets";
import type { PickHit, VertexHit } from "../store/document";
import { rimOfHit } from "./rimPick";
import type { ThreeDHost } from "./host";

const VIEW_KINDS: DrawingViewName[] = ["front", "top", "right", "left", "bottom", "back", "iso", "section", "detail"];
/** The sections' body: the engineering panels' inset rows and fields (editor.css `.threed-eng`). */
const BODY = "section-body threed-eng";
const DIMENSION_KINDS = ["linear", "aligned", "diameter", "radius", "angle"] as const;
type DimensionKind = (typeof DIMENSION_KINDS)[number];
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const;
type Vec3 = [number, number, number];
/** What a section cuts across: a standard axis, or the axis of a hole picked on the part. */
type Cut = keyof typeof AXES | "hole";

/** The axis a vector runs along most. */
const dominant = (v: readonly number[]): "x" | "y" | "z" => {
  const a = v.map(Math.abs);
  return a[0]! >= a[1]! && a[0]! >= a[2]! ? "x" : a[1]! >= a[2]! ? "y" : "z";
};
const round = (v: readonly number[]) => v.map((c) => Number(c.toFixed(4))) as Vec3;
const unit = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};
/** Whether two directions are the same line (either way round). */
const parallel = (a: readonly number[], b: readonly number[]) => {
  const [p, q] = [unit(a), unit(b)];
  return Math.abs(p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!) > 0.9999;
};

/**
 * DRAWING SHEETS (docs/engineering.md § engineering drawings): a `<sheet>` of the document, made and edited here and
 * drawn live beside its controls by the same pure renderer the 3D service and `commandagi threed sheet` use, so the
 * picture is the file. New sheet starts with three views at the scale that fits the paper; views (front, top, side,
 * iso, a section through a picked point — across X, Y or Z, or along the axis of a picked hole, so an angled hole is
 * sized on the sheet — and a detail round a picked point) are added and removed; dimensions are picked
 * on the geometry (the document's annotations, which every sheet measures on the rebuild); the title block reads the
 * document's name and engineering data, with what the sheet's `title` adds. Export writes the sheet as SVG, PDF or DXF
 * in the page, from the picture shown (`drawingSheets.ts`), and Print prints it at its paper size.
 */
export function DrawingsPanel({ host }: { host: ThreeDHost }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.drawingsPanel");
  const armPick = useStore((s) => s.armPick);
  const faceRef = useStore((s) => s.faceRef);
  const edgeRef = useStore((s) => s.edgeRef);
  const addAnnotation = useStore((s) => s.addAnnotation);
  const removeAnnotation = useStore((s) => s.removeAnnotation);
  const { doc, sheets, sheet, choose: setChosen, input, drawn, writeSheet, newSheet: makeSheet, fit, exportSheet, printSheet } = useDrawingSheets(host);
  const [viewKind, setViewKind] = useState<DrawingViewName>("iso");
  const [sectionAxis, setSectionAxis] = useState<Cut>("x");
  const [picking, setPicking] = useState<{ what: string; step: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const newSheet = () => void makeSheet();

  // "Create drawing" of the Object and Scene tabs opens this tab with a request: the new sheet is made once the rebuild
  // can be drawn (its scale fits the paper), and the request is spent.
  const newSheetRequested = useStore((s) => s.newSheetRequested);
  const clearNewSheetRequest = useStore((s) => s.clearNewSheetRequest);
  useEffect(() => {
    if (!newSheetRequested || !input) return;
    clearNewSheetRequest();
    newSheet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newSheetRequested, input]);
  /** Arm a pick; `read` makes what was clicked into a value, or says why it is not usable (the pick stays armed). */
  /** A corner too, when `corner` reads one (a dimension's anchor): the viewport shows the vertices as dots. */
  const pick = <T,>(what: string, step: number, kind: "face" | "edge", read: (hit: PickHit) => T | string, take: (value: T) => void, corner?: (hit: VertexHit) => T | string) => {
    setProblem(null);
    setPicking({ what, step });
    const use = (v: T | string) => {
      if (typeof v === "string") {
        setProblem(v);
        return false;
      }
      take(v);
      return true;
    };
    armPick({
      kind,
      take: (hit) => use(read(hit)),
      ...(corner ? { takeVertex: (hit: VertexHit) => use(corner(hit)) } : {}),
      end: () => setPicking((p) => (p?.what === what && p.step === step ? null : p)),
    });
  };
  /** A point on the part: a hole's centre (its rim, or a face with one hole), else the face or edge picked. */
  const pointOf = (hit: PickHit): Vec3 | string => {
    const r = useStore.getState().rebuildResult;
    if (!r) return t("noRebuild");
    const rim = rimOfHit(r, hit);
    if (rim && rim !== "several") return round(rim.center);
    const ref = "edge" in hit ? edgeRef(hit.edge) : "face" in hit ? faceRef(hit.face) : null;
    return ref ? round(ref.signature.point) : t("noRebuild");
  };
  const anchorOf = (hit: PickHit): TopoRef | string => ("edge" in hit ? edgeRef(hit.edge) : "face" in hit ? faceRef(hit.face) : null) ?? t("noRebuild");
  /**
   * The section that cuts along a picked hole's axis: its cutting plane is the hole's mouth, and the viewer stands on
   * the side the mouth opens on. That side is the mouth's own face normal: a circle's normal has no reliable sign, and
   * a section seen from inside the material removes the hole instead of showing it.
   */
  const holeSection = (hit: PickHit): { point: Vec3; normal: Vec3 } | string => {
    const r = useStore.getState().rebuildResult;
    if (!r) return t("noRebuild");
    const rim = rimOfHit(r, hit);
    if (rim === "several") return t("pickOneCircle");
    if (!rim) return t("pickCircle");
    // The observed bodies carry the faces (a rebuild result's bodies are kernel handles alone).
    const found = input?.observation.bodies.find((b) => b.id === rim.bodyId);
    // A copy of a source (`BodyObservation.instance`) is made whole: its source's faces, moved.
    const body = found && expandedBody(found, input?.observation.sources);
    // The clicked face is the mouth when the rim is its hole's; a rim edge names its own faces, and the mouth is the
    // planar one the circle's axis runs across.
    const mouth =
      "face" in hit
        ? body?.faces[hit.face.faceIndex]
        : body?.faces.find((f) => f.type === "plane" && f.edges?.includes(rim.edgeIndex) && parallel(f.normal, rim.normal));
    const normal = mouth && parallel(mouth.normal, rim.normal) ? mouth.normal : rim.normal;
    return { point: round(rim.center), normal: round(unit(normal)) };
  };
  const cornerOf = (hit: VertexHit): TopoRef => hit.ref;

  const addView = () => {
    if (!sheet) return;
    const id = freeId(viewKind, sheet.views.map((v) => v.id));
    if (viewKind === "section") {
      if (sectionAxis === "hole")
        return pick("section", 0, "edge", holeSection, ({ point, normal }) =>
          writeSheet({ ...sheet, views: [...sheet.views, { id, view: "section", section: { point, normal } } as DrawingViewSpec] }, "add a section along a hole"),
        );
      const normal = [...AXES[sectionAxis]] as Vec3;
      return pick("section", 0, "edge", pointOf, (point) =>
        writeSheet({ ...sheet, views: [...sheet.views, { id, view: "section", section: { point, normal } } as DrawingViewSpec] }, "add a section view"),
      );
    }
    if (viewKind === "detail") {
      const parent = sheet.views.find((v) => v.view !== "detail" && v.view !== "iso");
      if (!parent) return setProblem(t("detailNeedsView"));
      return pick("detail", 0, "edge", pointOf, (center) =>
        writeSheet({ ...sheet, views: [...sheet.views, { id, view: "detail", scale: (parent.scale ?? sheet.scale) * 2, detail: { of: parent.id, center, radius: 8 } } as DrawingViewSpec] }, "add a detail view"),
      );
    }
    writeSheet({ ...sheet, views: [...sheet.views, { id, view: viewKind }] }, "add a view");
  };

  const addDimension = (kind: DimensionKind) => {
    if (kind === "linear" || kind === "aligned")
      return pick(kind, 0, "edge", anchorOf, (a) =>
        pick(kind, 1, "edge", anchorOf, (b) => {
          // Aligned: the true distance between the two. Linear: along the model axis the two lie apart on most.
          if (kind === "aligned") return addAnnotation({ id: newId("ann"), type: "linearDimension", a: { type: "topo", ref: a }, b: { type: "topo", ref: b } });
          const along = a.kind === "face" && b.kind === "face" && a.signature.normal ? a.signature.normal : b.signature.point.map((c, k) => c - a.signature.point[k]!);
          addAnnotation({ id: newId("ann"), type: "linearDimension", a: { type: "topo", ref: a }, b: { type: "topo", ref: b }, axis: dominant(along) });
        }, cornerOf),
      cornerOf);
    if (kind === "diameter" || kind === "radius")
      return pick(kind, 0, "edge", (hit) => {
        const r = useStore.getState().rebuildResult;
        const rim = r ? rimOfHit(r, hit) : null;
        if (rim === "several") return t("pickOneCircle");
        const ref = rim ? edgeRef(rim) : null;
        if (!rim || !ref) return t("pickCircle");
        return { ref, radius: rim.radius };
      }, ({ ref, radius }) => addAnnotation({ id: newId("ann"), type: "radialDimension", measure: kind, center: { type: "topo", ref }, value: Number(radius.toFixed(4)) }));
    return pick("angle", 0, "face", anchorOf, (a) =>
      pick("angle", 1, "face", anchorOf, (b) => {
        const na = a.signature.normal, nb = b.signature.normal;
        if (!na || !nb) return;
        // The angle between the two faces' planes: rays from a common vertex along each face's normal.
        const vertex = midpoint(a.signature.point, b.signature.point);
        const ray = (n: readonly number[]): Anchor => ({ type: "point", at: round(vertex.map((c, k) => c + n[k]! * 20)) });
        addAnnotation({ id: newId("ann"), type: "angularDimension", vertex: { type: "point", at: round(vertex) }, a: ray(na), b: ray(nb) });
      }),
    );
  };

  // The sheet is written in the page from the picture shown, so it exports signed out and with no 3D service.
  const exportAs = async (format: "svg" | "pdf" | "dxf") => {
    setExporting(format);
    setProblem(null);
    try {
      await exportSheet(format);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(null);
    }
  };

  const dimensions = (doc.annotations ?? []).filter((a): a is Annotation => a.type === "linearDimension" || a.type === "radialDimension" || a.type === "angularDimension");
  const measured = drawn && "scene" in drawn ? drawn.scene.dimensions : [];
  const describe = (a: Annotation) => {
    const on = measured.find((d) => d.of === a.id);
    const kind = a.type === "linearDimension" ? (a.axis ? "linear" : "aligned") : a.type === "angularDimension" ? "angle" : a.type === "radialDimension" ? a.measure : "linear";
    return `${t(`dimensions.${kind}`)} ${on ? on.text : t("inNoView")}`;
  };

  return (
    <>
      <Section
        id="drawings"
        title={t("title")}
        bodyClassName={BODY}
        actions={
          <button type="button" aria-label={t("newSheet")} title={t("newSheet")} onClick={newSheet} disabled={!input}>
            <AddIcon glyph={Icons.Sheet} />
          </button>
        }
      >
        {sheets.length > 1 && (
          <FieldRow label={t("sheet")}>
            <select aria-label={t("sheet")} value={sheet?.id} onChange={(e) => setChosen(e.target.value)}>
              {sheets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name ?? s.id}
                </option>
              ))}
            </select>
          </FieldRow>
        )}
        {!sheet && <div className="hintline">{t("none")}</div>}

        {sheet && (
          <>
            <div className="drawing-preview" data-sheet-preview={sheet.id}>
              {drawn &&
                "svgs" in drawn &&
                drawn.svgs.map((svg, i) => (
                  <div key={i} data-sheet-page={i + 1}>
                    {drawn.svgs.length > 1 && <div className="hintline">{t("page", { n: i + 1, count: drawn.svgs.length })}</div>}
                    <div className="drawing-sheet-svg" dangerouslySetInnerHTML={{ __html: svg }} />
                  </div>
                ))}
              {drawn && "error" in drawn && (
                <div className="hintline" role="alert">
                  {drawn.error}
                </div>
              )}
              {!drawn && <div className="hintline">{t("waiting")}</div>}
            </div>
            {drawn && "scene" in drawn && drawn.scene.warnings.length > 0 && (
              <ul className="checks-list" role="alert" data-sheet-warnings="">
                {drawn.scene.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            <div className="threed-export-actions">
              {(["svg", "pdf", "dxf"] as const).map((f) => (
                <button key={f} type="button" disabled={!!exporting} onClick={() => void exportAs(f)}>
                  {exporting === f ? t("exporting") : t(`export.${f}`)}
                </button>
              ))}
              <button type="button" disabled={!drawn || !("scene" in drawn)} onClick={printSheet}>
                {t("print")}
              </button>
            </div>
            {problem && (
              <div className="hintline" role="alert">
                {problem}
              </div>
            )}
          </>
        )}
      </Section>
      {sheet && (
        <>
          <Section
            id="drawing-sheet"
            title={t("sheetSection")}
            bodyClassName={BODY}
            actions={
              <>
                <button type="button" aria-label={t("fit")} title={t("fit")} onClick={() => fit()} disabled={!input}>
                  <Icons.Maximize className="h-4 w-4" />
                </button>
                <button type="button" aria-label={t("removeSheet")} title={t("removeSheet")} onClick={() => writeSheet(null, "remove a drawing sheet")}>
                  <Icons.Trash className="h-4 w-4" />
                </button>
              </>
            }
          >
            <LiveSchemaForm
              key={`${sheet.id}:sheet`}
              schema={SHEET_SCHEMA}
              value={sheet as unknown as Record<string, unknown>}
              onCommit={(patch) => writeSheet({ ...sheet, ...patch } as DrawingSheet, `sheet:${sheet.id}`)}
              labels={DRAWING_SHEET_LABELS}
            />

          </Section>
          <Section id="drawing-views" title={t("viewsSection")} bodyClassName={BODY}>
            <ul className="checks-list" data-sheet-views="">
              {sheet.views.map((v) => (
                <li key={v.id} data-view={v.id}>
                  <strong>{v.id}</strong> {t(`views.${v.view}`)}
                  {v.view === "detail" && v.detail ? ` — ${t("detailOf", { of: v.detail.of, radius: v.detail.radius })}` : ""}
                  <IconButton
                    size="xs"
                    aria-label={t("removeView", { id: v.id })}
                    title={t("removeView", { id: v.id })}
                    disabled={sheet.views.length < 2}
                    onClick={() => writeSheet({ ...sheet, views: sheet.views.filter((x) => x.id !== v.id && !(x.view === "detail" && x.detail?.of === v.id)) }, "remove a view")}
                  >
                    <Icons.Trash className="h-4 w-4" />
                  </IconButton>
                </li>
              ))}
            </ul>
            <FieldRow label={t("viewKind")}>
              <select aria-label={t("viewKind")} value={viewKind} onChange={(e) => setViewKind(e.target.value as DrawingViewName)}>
                {VIEW_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`views.${k}`)}
                  </option>
                ))}
              </select>
            </FieldRow>
            {viewKind === "section" && (
              <FieldRow label={t("sectionNormal")}>
                <select aria-label={t("sectionNormal")} value={sectionAxis} onChange={(e) => setSectionAxis(e.target.value as Cut)}>
                  {[...Object.keys(AXES), "hole"].map((a) => (
                    <option key={a} value={a}>
                      {a === "hole" ? t("cutHole") : a.toUpperCase()}
                    </option>
                  ))}
                </select>
              </FieldRow>
            )}
            <button type="button" className="btn sm" aria-pressed={!!picking && (picking.what === "section" || picking.what === "detail")} onClick={addView}>
              {picking && (picking.what === "section" || picking.what === "detail") ? (viewKind === "section" && sectionAxis === "hole" ? t("pickHoleAt") : t("pickPoint")) : t("addView")}
            </button>
          </Section>
          <Section id="drawing-dimensions" title={t("dimensionsSection")} bodyClassName={BODY}>
            <div className="hintline">{t("dimensionsHint")}</div>
            <div className="threed-export-actions">
              {DIMENSION_KINDS.map((k) => (
                <button key={k} type="button" aria-pressed={picking?.what === k} onClick={() => addDimension(k)}>
                  {picking?.what === k ? t(`picks.${k}.${picking.step}`) : t(`add.${k}`)}
                </button>
              ))}
            </div>
            <ul className="checks-list" data-sheet-dimensions="">
              {dimensions.map((a) => (
                <li key={a.id} data-dimension={a.id}>
                  {describe(a)}
                  <IconButton size="xs" aria-label={t("removeDimension")} title={t("removeDimension")} onClick={() => removeAnnotation(a.id)}>
                    <Icons.Trash className="h-4 w-4" />
                  </IconButton>
                </li>
              ))}
            </ul>
          </Section>
          <Section id="drawing-title" title={t("titleSection")} bodyClassName={BODY}>
            {drawn && "scene" in drawn && (
              <div className="hintline" data-title-from-document="">
                {t("fromDocument", {
                  title: drawn.scene.title.title ?? "",
                  number: drawn.scene.title.number || "—",
                  material: drawn.scene.title.material || "—",
                  mass: drawn.scene.title.mass || "—",
                })}
              </div>
            )}
            <LiveSchemaForm
              key={`${sheet.id}:title`}
              schema={TITLE_SCHEMA}
              value={(sheet.title ?? {}) as Record<string, unknown>}
              onCommit={(patch) => {
                const title = { ...(sheet.title ?? {}), ...patch } as Record<string, unknown>;
                for (const k of Object.keys(title)) if (title[k] === undefined) delete title[k];
                const { title: _old, ...rest } = sheet;
                writeSheet(Object.keys(title).length ? { ...rest, title } : rest, `sheet:${sheet.id}:title`);
              }}
              labels={DRAWING_TITLE_LABELS}
            />
          </Section>
        </>
      )}
    </>
  );
}

import { useEffect, useMemo, useRef } from "react";
import clsx from "clsx";
import {
  MousePointer2,
  Minus,
  Square,
  Circle as CircleIcon,
  Egg,
  Spline,
  Triangle,
  Hexagon,
  Trash2,
  Scissors,
  MoveUpRight,
  SplitSquareHorizontal,
  Pencil,
  Ruler,
  CornerUpLeft,
  Slice,
  Pill,
  FlipHorizontal2,
  Box,
  RotateCw,
  Move,
  Grid3x3,
  CircleDot,
  Type as TypeIcon,
  PenLine,
  Pin,
  PinOff,
  Unlink,
  AlertTriangle,
  CopyMinus,
  Lock,
  Wand2,
  Rainbow,
  Unlink2,
  Split,
  Merge,
  FilePlus2,
} from "lucide-react";
import { CONSTRAINT_GLYPHS } from "./constraintGlyphs";
import {
  Ribbon,
  RibbonGroup,
  SelectionPalette,
  resolveSelectionPalette,
  track,
} from "@commandagi/appkit-ui";
import { ToolOptionsBar } from "@commandagi/appkit-ui/operations";
import { useDocumentStore } from "../store/context";
import type { ConstraintKind } from "@commandagi/3d-core/sketch/types";
import { deleteEntity } from "../model/sketch/edit";
import { CONSTRAINT_DEFS, classifySelection } from "../model/sketch/constraint-defs";
import { useTranslations } from "../../messages";
import { createSketchConstraintPalette, type ThreeDSelection } from "./selectionPalette";
import { useLastCanvasPointerRect } from "./canvasPointerAnchor";
import { bodyIsPinnable } from "../model/sketch/external";
import { sketchFreedom } from "../model/sketch/solver";
import { loadedPlaneGcs } from "@commandagi/gcs-core";
import { SKETCH_TOOLS } from "../../operations";
import { DeclaredOp, useStoredToolOptions } from "./declaredOperations";
import { applySketchToolOptions } from "./sketchToolOptions";
import { FONT_FILE_ACCEPT, useSketchFonts } from "./sketchFonts";

/** The drawing tools the ribbon's first group holds; the rest are in its Tools group. */
const DRAW = new Set(["select", "line", "rectangle", "circle", "arc", "polygon", "slot", "spline"]);
/** The edits the ribbon's second group holds. */
const EDIT = new Set(["trim", "extend", "fillet", "chamfer", "dimension"]);

/** The sketch tools' icons, by the store's name of each tool (their declarations are SKETCH_TOOLS). */
const ICONS: Record<string, typeof Minus> = {
  select: MousePointer2,
  line: Minus,
  rectangle: Square,
  circle: CircleIcon,
  arc: Spline,
  arc3: Triangle,
  ellipse: Egg,
  polygon: Hexagon,
  slot: Pill,
  spline: Pencil,
  trim: Scissors,
  extend: MoveUpRight,
  split: SplitSquareHorizontal,
  fillet: CornerUpLeft,
  chamfer: Slice,
  dimension: Ruler,
  conic: Rainbow,
  break: Unlink2,
  divide: Split,
  blend: Merge,
  text: TypeIcon,
};

/**
 * The active sketch tool's options: the tool row's options bar, on a line under the sketch ribbon, drawn from the tool's
 * declaration (ToolOptionsBar) and kept in settings.json (`3d.tools.<tool>.<option>`). Only a tool with options of
 * its own has one (a tool's way to draw — a centre rectangle, a 3-point circle, an arc slot —, the polygon's side count,
 * the corner tools' distances, a conic's rho, a divide's pieces); snap and grid are not here because they act on every
 * sketch tool and on the object gizmo, so they stay in the ribbon's Snap group. The viewport reads the values from the
 * store as it draws (`applySketchToolOptions`).
 */
export function SketchToolOptions() {
  const useStore = useDocumentStore();
  const active = useStore((s) => s.sketchTool);
  const declared = SKETCH_TOOLS.find((t) => t.sketchTool === active);
  if (!declared || Object.keys(declared.options?.properties ?? {}).length === 0) return null;
  return <SketchToolOptionsBar key={declared.sketchTool} declared={declared} />;
}

function SketchToolOptionsBar({ declared }: { declared: (typeof SKETCH_TOOLS)[number] }) {
  const useStore = useDocumentStore();
  const [value, set] = useStoredToolOptions(declared, (o) => applySketchToolOptions(useStore.getState(), declared.sketchTool, o as Record<string, unknown>));
  // A line of its own under the ribbon (editor.css `.threed-tool-options`): on the ribbon's one line it took the width
  // the tools had, and every sketch tool went behind the ribbon's ⋯.
  const className = "threed-tool-options";
  if (declared.sketchTool === "text") return <TextToolOptionsBar declared={declared} value={value} set={set} className={className} />;
  return <ToolOptionsBar tool={declared} value={value} onChange={set} className={className} />;
}

/** The Text tool's bar: its typeface is a bundled face or a font file of the design's folder, and a person adds one. */
function TextToolOptionsBar({
  declared,
  value,
  set,
  className,
}: {
  declared: (typeof SKETCH_TOOLS)[number];
  value: object;
  set: (option: never, v: unknown) => void;
  className: string;
}) {
  const t = useTranslations("editors.3d-design.sketchToolbar");
  const useStore = useDocumentStore();
  const fonts = useSketchFonts();
  const pick = useRef<HTMLInputElement>(null);
  const add = async (file: File | undefined) => {
    if (!file) return;
    try {
      const name = await fonts.addFont(file);
      (set as (o: string, v: unknown) => void)("font", name);
      useStore.setState({ sketchNote: null });
    } catch (err) {
      useStore.setState({ sketchNote: err instanceof Error ? err.message : String(err) });
    }
  };
  return (
    <>
      <ToolOptionsBar tool={declared} value={value} onChange={set as never} className={className} choices={{ font: fonts.choices } as never}>
        {fonts.canAdd && (
          <button type="button" title={t("text.addFontTitle")} aria-label={t("text.addFont")} onClick={() => pick.current?.click()} className="text-text-soft hover:bg-panel-3 hover:text-text inline-flex h-6 w-6 items-center justify-center rounded-sm">
            <FilePlus2 size={14} />
          </button>
        )}
      </ToolOptionsBar>
      {/* Outside the bar: the bar measures its children to fold what does not fit, and a hidden input has no place. */}
      {fonts.canAdd && (
        <input
          ref={pick}
          type="file"
          hidden
          accept={FONT_FILE_ACCEPT}
          data-font-file=""
          onChange={(e) => {
            void add(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      )}
    </>
  );
}

/**
 * The sketch-mode top ribbon. Renders inline in the top toolbar area, styled
 * like the main toolbar (`.toolbar` / `.group` / `.group-label`). It replaces
 * the old floating sketch HUD: it selects the active tool, applies constraints
 * to the viewport selection, and reports solve status. The drawing surface is
 * the 3D viewport (which projects the mouse onto the sketch plane).
 */
export function SketchToolbar() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sketchToolbar");
  const tool = useStore((s) => s.sketchTool);
  const setSketchTool = useStore((s) => s.setSketchTool);
  const addConstraint = useStore((s) => s.addSketchConstraint);
  const selection = useStore((s) => s.sketchSelection);
  const activeSketch = useStore((s) => s.activeSketch);
  const doc = useStore((s) => s.doc);
  const updateActiveSketch = useStore((s) => s.updateActiveSketch);
  const sketchMirror = useStore((s) => s.sketchMirror);
  const sketchMirrorLine = useStore((s) => s.sketchMirrorLine);
  const sketchToggleConstruction = useStore((s) => s.sketchToggleConstruction);
  const sketchToggleFixed = useStore((s) => s.sketchToggleFixed);
  const projectGeometry = useStore((s) => s.projectGeometryToSketch);
  const clearProjections = useStore((s) => s.clearSketchProjections);
  const beginPin = useStore((s) => s.beginPinSketchPoint);
  const unpin = useStore((s) => s.unpinSketchPoint);
  // Bodies this sketch may PIN to: only those built entirely before it in the timeline. A body built
  // (or modified) later is either a cycle or a shape that differs from what is on screen at this
  // sketch's point in the history — see Viewport's `pinCandidateBodies`.
  const pinnableBodies = useStore((s) => {
    const sketchId = s.activeSketch;
    if (!sketchId) return 0;
    return (s.rebuildResult?.bodies ?? []).filter((b) =>
      bodyIsPinnable(s.doc, sketchId, b.featureIds),
    ).length;
  });
  const selectedBody = useStore((s) => s.selectedBody);
  const refused = useStore((s) => s.sketchConflict);
  const snap = useStore((s) => s.snap);
  const setSnap = useStore((s) => s.setSnap);
  const autoConstrain = useStore((s) => s.autoConstrain);
  const setAutoConstrain = useStore((s) => s.setAutoConstrain);

  const exitSketch = useStore((s) => s.exitSketch);

  const feat = activeSketch ? doc.features[activeSketch] : undefined;
  const sketch = feat && feat.type === "sketch" ? feat.sketch : null;
  // Extrude/Revolve are reachable HERE, in sketch mode (they were previously only in the model toolbar,
  // which is hidden while sketching — so they could never be used). Enabled once the sketch has geometry.
  const hasGeometry = !!sketch && Object.keys(sketch.segments).length > 0;
  const tools = useTranslations("editors.3d-design.tools");

  const classified = sketch ? classifySelection(sketch, selection) : null;

  // A dimension is added at the value the geometry has now; its label then opens in the canvas for the value
  // (Viewport's inline dimension editor), as in Fusion and Onshape.
  const applyConstraint = (kind: ConstraintKind) => addConstraint(kind);

  const deleteSelected = () => {
    if (selection.length === 0) return;
    updateActiveSketch((s) => {
      for (const id of selection) deleteEntity(s, id);
    });
    useStore.getState().clearSketchSelection();
  };

  const hasSel = selection.length > 0;

  // ── Selection palette (docs/architecture/platform primitive: @commandagi/appkit-ui's SelectionPalette) ──
  // The action list is EXACTLY `CONSTRAINT_DEFS` filtered to what the current selection accepts — the
  // same `classified`/`c.operands()` check the ribbon buttons above already use for their own
  // disabled state, reused rather than re-derived. See ./selectionPalette.ts.
  const validConstraints = useMemo(
    () =>
      classified
        ? CONSTRAINT_DEFS.filter((c) => c.operands(classified) !== null).map((c) => ({
            kind: c.kind,
            label: t(`constraints.${c.kind}.label`),
            hint: t(`constraints.${c.kind}.hint`),
            ...(c.value ? { value: c.value } : {}),
          }))
        : [],
    [classified, t],
  );

  const paletteSelection: ThreeDSelection | null = hasSel
    ? { kind: "sketchConstraint", count: selection.length, valid: validConstraints }
    : null;

  const selectionPaletteSource = useMemo(
    () =>
      createSketchConstraintPalette({
        labels: { deleteEntities: t("constraints.deleteTitle") },
        onApplyConstraint: (kind) => applyConstraint(kind),
        onDeleteEntities: deleteSelected,
      }),
    // `applyConstraint`/`deleteSelected` are fresh closures every render (they read `selection`/
    // `sketch` directly) — including them keeps the source correct at the cost of memoizing less.
    [t, applyConstraint, deleteSelected],
  );

  const paletteActions = useMemo(
    () => resolveSelectionPalette(selectionPaletteSource, paletteSelection),
    [selectionPaletteSource, paletteSelection],
  );

  const paletteAnchor = useLastCanvasPointerRect(hasSel);

  const paletteKind = paletteSelection?.kind;
  useEffect(() => {
    if (paletteKind) track("selection_made", { editorId: "3d-design", kind: paletteKind });
  }, [paletteKind]);

  // PINNING acts on exactly one POINT. A pin drives a single (u,v); "pin these three points to that
  // corner" is not a thing, and a multi-select would have to invent which one it meant.
  const pinPoint =
    sketch && selection.length === 1 && sketch.points[selection[0]!] ? selection[0]! : null;
  const pinnedPoint = pinPoint && sketch?.points[pinPoint]?.pin ? pinPoint : null;
  const projectionCount = sketch?.projectionOrder?.length ?? 0;

  const status = sketch?.solveStatus;
  const dof = sketch?.dof;
  const statusBadge = clsx(
    "badge",
    status === "ok" ? "good" : status === "under" ? "warn" : status ? "bad" : "",
  );
  // "FULLY DEFINED" IS A PER-ENTITY FACT, and the solve's diagnosis says which constraints conflict.
  // Both come from graphics (`solveSketch`'s report, `sketchFreedom`), never from counting constraints
  // here. Freedom is measured for the SELECTION only — one backend solve per entity — and only on a
  // sketch whose own solve succeeded, since a count of free directions means nothing in a conflict.
  const solved = useStore((s) =>
    s.activeSketch ? s.rebuildResult?.sketches.get(s.activeSketch)?.solve : undefined,
  );
  const selectionFreedom = useMemo(() => {
    if (!sketch || !solved || solved.status === "inconsistent" || solved.conflicting.length) return null;
    const ids = selection.filter((id) => sketch.points[id] || sketch.segments[id]);
    // The page's ONE PlaneGCS instance — the one the document store loaded. Until 2026-09-11 this read a
    // second singleton nothing ever filled, so it was always null and freedom was never shown.
    const gcs = loadedPlaneGcs();
    if (!ids.length || !gcs) return null;
    const f = sketchFreedom(sketch, gcs, ids);
    let free = 0;
    for (const n of f.free.values()) free = Math.max(free, n);
    return f.free.size ? free : null;
  }, [sketch, solved, selection]);
  const constraintList = (ids: readonly string[]): string =>
    new Intl.ListFormat(undefined, { type: "conjunction" }).format(
      ids.flatMap((id) => {
        const c = sketch?.constraints[id];
        if (!c) return [];
        return [
          t("status.constraintRef", {
            label: t(`constraints.${c.kind}.label`),
            n: (sketch?.constraintOrder.indexOf(id) ?? -1) + 1,
          }),
        ];
      }),
    );

  const toolButton = ({ sketchTool: toolId, id, shortcut }: (typeof SKETCH_TOOLS)[number]) => {
    const label = tools(`${id}.label`);
    const Icon = ICONS[toolId]!;
    return (
      <button key={toolId} className={clsx(tool === toolId && "active")} title={shortcut ? `${label} (${shortcut})` : label} aria-label={label} onClick={() => setSketchTool(toolId)}>
        <Icon size={14} />
      </button>
    );
  };

  return (
    <>
      <Ribbon tone="dense" overflow="menu">
        {/* Draw — the drawing tools used most, first: a group too wide for the row goes whole into the ribbon's ⋯, so the
          tools are split, and the first stays in sight on a narrow row. Each is an icon, its words its name and title. */}
        <RibbonGroup label={t("groups.draw")}>{SKETCH_TOOLS.filter((x) => DRAW.has(x.sketchTool)).map(toolButton)}</RibbonGroup>

        {/* Edit — the edits of what is drawn people reach for most, and the dimension. */}
        <RibbonGroup label={t("groups.edit")}>{SKETCH_TOOLS.filter((x) => EDIT.has(x.sketchTool)).map(toolButton)}</RibbonGroup>

        {/* Create — extrude / revolve the drawn profile into a solid (then return to the model). */}
        <RibbonGroup label={t("groups.create")}>
          <DeclaredOp id="extrude" icon={<Box size={14} />} disabled={!hasGeometry} after={exitSketch} />
          <DeclaredOp id="revolve" icon={<RotateCw size={14} />} disabled={!hasGeometry} after={exitSketch} />
        </RibbonGroup>

        {/* Tools — the other curves and edits. */}
        <RibbonGroup label={t("groups.tools")}>{SKETCH_TOOLS.filter((x) => !DRAW.has(x.sketchTool) && !EDIT.has(x.sketchTool)).map(toolButton)}</RibbonGroup>

        {/* Modify */}
        <RibbonGroup label={t("groups.modify")}>
          <DeclaredOp id="sketchOffset" icon={<MoveUpRight size={14} />} />
          <button
            title={t("modify.mirrorXTitle")}
            onClick={() => sketchMirror("x")}
            disabled={!hasSel}
          >
            <FlipHorizontal2 size={14} /> {t("modify.mirrorX")}
          </button>
          <button
            title={t("modify.mirrorYTitle")}
            onClick={() => sketchMirror("y")}
            disabled={!hasSel}
          >
            <FlipHorizontal2 size={14} /> {t("modify.mirrorY")}
          </button>
          <button
            title={t("modify.mirrorLineTitle")}
            onClick={() => sketchMirrorLine()}
            disabled={!hasSel}
          >
            <PenLine size={14} /> {t("modify.mirrorLine")}
          </button>
          <DeclaredOp id="sketchMove" icon={<Move size={14} />} />
          <DeclaredOp id="sketchPattern" icon={<Grid3x3 size={14} />} />
          <DeclaredOp id="sketchCircularPattern" icon={<CircleDot size={14} />} />
          <button
            title={t("modify.constructionTitle")}
            onClick={() => sketchToggleConstruction()}
            disabled={!hasSel}
          >
            <SplitSquareHorizontal size={14} /> {t("modify.construction")}
          </button>
          <DeclaredOp id="sketchText" icon={<TypeIcon size={14} />} />
          <button
            title={
              pinnableBodies === 0
                ? t("modify.projectTitleNone")
                : selectedBody
                  ? t("modify.projectTitleSelected")
                  : t("modify.projectTitleAll")
            }
            onClick={() => projectGeometry()}
            disabled={pinnableBodies === 0}
          >
            <FlipHorizontal2 size={14} /> {t("modify.project")}
          </button>
          {/* A projection is LIVE — its geometry is regenerated from the model on every rebuild — so it
            needs a way off, which a one-shot copy never did. */}
          {projectionCount > 0 && (
            <button
              title={t("modify.unprojectTitle", { count: projectionCount })}
              onClick={() => clearProjections()}
            >
              <Unlink size={14} /> {t("modify.unproject")}
            </button>
          )}
          {/* Pin / unpin the selected point to the model. Unlike Project (which copies edges in once,
            as dumb geometry), a pin stays live: the point is re-derived from the b-rep on every
            rebuild, so the sketch follows the solid it references. */}
          {pinnedPoint ? (
            <button
              title={t("modify.unpinTitle", {
                label: sketch?.points[pinnedPoint]?.pin?.label ?? t("modify.pin"),
              })}
              onClick={() => unpin(pinnedPoint)}
            >
              <PinOff size={14} /> {t("modify.unpin")}
            </button>
          ) : (
            <button
              title={
                pinnableBodies === 0
                  ? t("modify.pinTitleNone")
                  : pinPoint
                    ? t("modify.pinTitle")
                    : t("modify.pinTitleNoPoint")
              }
              onClick={() => pinPoint && beginPin(pinPoint)}
              disabled={pinnableBodies === 0 || !pinPoint}
            >
              <Pin size={14} /> {t("modify.pin")}
            </button>
          )}
        </RibbonGroup>

        {/* Snap */}
        <RibbonGroup label={t("groups.snap")}>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.enableTitle")}
          >
            <input
              type="checkbox"
              checked={snap.enabled}
              onChange={(e) => setSnap({ enabled: e.target.checked })}
            />
            {t("snap.enable")}
          </label>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.endpointTitle")}
          >
            <input
              type="checkbox"
              checked={snap.endpoint}
              onChange={(e) => setSnap({ endpoint: e.target.checked })}
            />
            {t("snap.endpoint")}
          </label>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.midpointTitle")}
          >
            <input
              type="checkbox"
              checked={snap.midpoint}
              onChange={(e) => setSnap({ midpoint: e.target.checked })}
            />
            {t("snap.midpoint")}
          </label>
          {/* The MODEL's own geometry, projected onto this plane. A snap copies a coordinate; it creates
            no dependency on the solid (that is what Pin is for). `modelEdge` is split out because
            sliding along a projected edge competes with free placement everywhere, while corners and
            hole centres compete only at a handful of spots. */}
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.modelTitle")}
          >
            <input
              type="checkbox"
              checked={snap.model}
              onChange={(e) => setSnap({ model: e.target.checked })}
            />
            {t("snap.model")}
          </label>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.modelEdgeTitle")}
          >
            <input
              type="checkbox"
              checked={snap.modelEdge}
              disabled={!snap.model}
              onChange={(e) => setSnap({ modelEdge: e.target.checked })}
            />
            {t("snap.modelEdge")}
          </label>
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.gridTitle")}
          >
            <input
              type="checkbox"
              checked={snap.grid}
              onChange={(e) => setSnap({ grid: e.target.checked })}
            />
            {t("snap.grid")}
          </label>
          {snap.grid && (
            <input
              type="number"
              min={0.1}
              step={1}
              value={snap.gridSize}
              style={{ width: 48 }}
              title={t("snap.gridSizeTitle")}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setSnap({ gridSize: n });
              }}
            />
          )}
          <label
            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
            title={t("snap.autoTitle")}
          >
            <input
              type="checkbox"
              checked={autoConstrain}
              onChange={(e) => setAutoConstrain(e.target.checked)}
            />
            {t("snap.auto")}
          </label>
          <button title={t("snap.autoOnceTitle")} aria-label={t("snap.autoOnce")} onClick={() => useStore.getState().sketchAutoConstrain()} disabled={!hasGeometry}>
            <Wand2 size={14} />
          </button>
        </RibbonGroup>

        {/* Constraints */}
        <RibbonGroup label={t("groups.constraints")}>
          {CONSTRAINT_DEFS.map((c) => {
            const ok = classified ? c.operands(classified) !== null : false;
            const label = t(`constraints.${c.kind}.label`);
            const hint = t(`constraints.${c.kind}.hint`);
            return (
              <button
                key={c.kind}
                title={`${label} — ${hint}`}
                aria-label={label}
                data-constraint={c.kind}
                onClick={() => applyConstraint(c.kind)}
                disabled={!ok}
              >
                {CONSTRAINT_GLYPHS[c.kind]}
                <span>
                  {label}
                  {c.value ? "…" : ""}
                </span>
              </button>
            );
          })}
          <button
            title={`${t("constraints.fix.label")} — ${t("constraints.fix.hint")}`}
            aria-label={t("constraints.fix.label")}
            data-constraint="fix"
            onClick={() => sketchToggleFixed()}
            disabled={!hasSel}
          >
            <Lock size={14} />
            <span>{t("constraints.fix.label")}</span>
          </button>
          <button
            className="danger"
            title={t("constraints.deleteTitle")}
            aria-label={t("constraints.deleteTitle")}
            onClick={deleteSelected}
            disabled={selection.length === 0}
          >
            <Trash2 size={14} />
          </button>
        </RibbonGroup>

        {/* Sketch */}
        <RibbonGroup label={t("groups.sketch")}>
          {status ? (
            <span className={statusBadge}>
              {status === "under" && dof != null ? t("status.free", { count: dof }) : t(`status.${status}`)}
            </span>
          ) : (
            <span className="badge">{t("status.empty")}</span>
          )}
          {solved && solved.conflicting.length > 0 && (
            <button
              className="danger"
              title={t("status.selectConstraints")}
              onClick={() => {
                track("sketch_select_conflicting", { count: solved.conflicting.length });
                useStore.getState().setSketchSelection([...solved.conflicting]);
              }}
            >
              <AlertTriangle size={14} />
              <span>{t("status.conflicting", { list: constraintList(solved.conflicting) })}</span>
            </button>
          )}
          {refused && (
            <button
              className="danger"
              data-sketch-refusal
              title={t("status.selectConstraints")}
              onClick={() => useStore.getState().setSketchSelection([...refused.with])}
            >
              <AlertTriangle size={14} />
              <span>
                {t(refused.conflicting ? "status.refusedConflict" : "status.refusedRepeat", {
                  label: t(`constraints.${refused.kind}.label`),
                  list: constraintList(refused.with),
                })}
              </span>
            </button>
          )}
          {solved && solved.redundant.length > 0 && (
            <button
              title={t("status.selectConstraints")}
              onClick={() => {
                track("sketch_select_redundant", { count: solved.redundant.length });
                useStore.getState().setSketchSelection([...solved.redundant]);
              }}
            >
              <CopyMinus size={14} />
              <span>{t("status.redundant", { list: constraintList(solved.redundant) })}</span>
            </button>
          )}
          {selectionFreedom != null && (
            <span className={clsx("badge", selectionFreedom === 0 ? "good" : "warn")}>
              {selectionFreedom === 0
                ? t("status.selectionDefined")
                : t("status.selectionFree", { count: selectionFreedom })}
            </span>
          )}
        </RibbonGroup>
      </Ribbon>
      <SelectionPalette
        actions={paletteActions}
        anchorRect={paletteAnchor}
        onDismiss={() => useStore.getState().clearSketchSelection()}
        editorId="3d-design"
        selectionKind={paletteSelection?.kind ?? ""}
      />
    </>
  );
}

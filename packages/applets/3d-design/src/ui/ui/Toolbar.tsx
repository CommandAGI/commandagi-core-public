import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Square,
  Box,
  Cylinder,
  Circle,
  Cone,
  RotateCw,
  Scissors,
  Slice,
  Layers,
  Grid3x3,
  CircleDot,
  FlipHorizontal2,
  Spline,
  TriangleRight,
  CircleDashed,
  SquareDashed,
  Bolt,
  Frame,
  Move3d,
  SplitSquareHorizontal,
  Maximize,
  Shapes,
  CornerDownRight,
  Eraser,
  Type,
  Sparkles,
  Shuffle,
  Box as BoxIcon,
  CircleDot as CircleDotIcon,
  Sparkle,
  Boxes,
  Cable,
} from "lucide-react";
import {
  toast,
  toastError,
  OpPanel,
  Ribbon,
  RibbonGroup,
  SelectionPalette,
  resolveSelectionPalette,
  track,
} from "@commandagi/appkit-ui";
import { useDocumentStore } from "../store/context";
import { ModelGenerateDialog } from "./ModelGenerateDialog";
import { useTranslations } from "../../messages";
import { createFacePalette, type ThreeDSelection } from "./selectionPalette";
import { useLastCanvasPointerRect } from "./canvasPointerAnchor";
import { DeclaredOp, operationById, usePickThenRun, useRunOperation } from "./declaredOperations";

/**
 * The modelling ribbon — every parametric operation, unconditionally. Each operation's button opens its declared
 * panel (declaredOperations.tsx): the form is made from the operation's declaration, and what it acts on is what is
 * picked in the viewport.
 *
 * TOOL FIRST (owner, 2026-11-06): no button waits for a selection. A click starts the operation, and its panel asks
 * for each input in turn ("pick a sketch or a profile", "pick an axis"): the next clicks in the view fill them. What
 * is selected first and fits fills them at once. Mate flush and Convert, which have no form, pick in the same way
 * (`usePickThenRun`).
 *
 * `trailing` is the DOMAIN's group (mesh's Sculpt/Paint, a volume's display controls, a simulation's
 * transport), rendered as the last group of this same ribbon. It is a parameter rather than a sibling
 * node because a second `<Ribbon>` beside this one is a second wrapping context: its group would break
 * onto a line of its own instead of flowing after Pattern.
 */
export function Toolbar({ trailing }: { trailing?: ReactNode } = {}) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.toolbar");
  const selFaces = useStore((s) => s.selFaces);
  const selectedFeature = useStore((s) => s.selectedFeature);
  const selectedBody = useStore((s) => s.selectedBody);
  const convertSelection = useStore((s) => s.convertSelection);
  const picks = useTranslations("editors.3d-design.picks");
  const pickThenRun = usePickThenRun();
  const hasSelection = !!selectedBody || !!selectedFeature;
  const doConvert = (to: "mesh" | "points" | "splat") =>
    pickThenRun(
      "body",
      () => !!useStore.getState().selectedBody || !!useStore.getState().selectedFeature,
      () => {
        const res = convertSelection(to);
        if (res.ok) toast(res.message);
        else toastError(res.message);
      },
      picks("body"),
    );
  // Two faces of two bodies: the second click completes the pair.
  const twoBodies = () => {
    const sel = useStore.getState().selFaces;
    return sel.length >= 2 && sel[0]!.bodyId !== sel[1]!.bodyId;
  };
  const doMateFlush = () => pickThenRun("face", twoBodies, mateFlushFaces, picks("twoFaces"));
  const setPickingSketchPlane = useStore((s) => s.setPickingSketchPlane);
  const pickingSketchPlane = useStore((s) => s.pickingSketchPlane);
  const mateFlushFaces = useStore((s) => s.mateFlushFaces);
  const startSketch = useStore((s) => s.startSketch);
  const faceRef = useStore((s) => s.faceRef);
  const [genTask, setGenTask] = useState<{ task: string; title: string } | null>(null);
  const run = useRunOperation();
  const runById = (id: string) => run(operationById(id)!);
  const rodTool = useStore((s) => s.rodTool);
  const setRodTool = useStore((s) => s.setRodTool);


  // ── Selection palette (docs/architecture/platform primitive: @commandagi/appkit-ui's SelectionPalette) ──
  // A `face` selection's actions are a function of CARDINALITY — one face offers New sketch + Full round,
  // two offer the face-PAIR ops (Mirror, Mate flush) — decided inside ./selectionPalette.ts's
  // `createFacePalette`, running the same declared operations as the ribbon's buttons.
  const paletteSelection: ThreeDSelection | null =
    selFaces.length > 0 ? { kind: "face", count: selFaces.length } : null;
  const ops = useTranslations("editors.3d-design.operations");

  const selectionPaletteSource = useMemo(
    () =>
      createFacePalette({
        labels: {
          newSketch: t("sketch.button"),
          fillet: ops("fullRound.label"),
          mirror: ops("mirror.label"),
          mateFlush: t("modify.mateFlush"),
          deleteFaces: ops("deleteFace.label"),
        },
        onNewSketchFromFace: () => {
          const sel = useStore.getState().selFaces[0];
          const ref = sel ? faceRef(sel) : null;
          if (ref) startSketch({ type: "face", ref });
        },
        onFilletFace: () => runById("fullRound"),
        onMirrorAboutFace: () => runById("mirror"),
        onMateFlushFaces: mateFlushFaces,
        onDeleteFaces: () => runById("deleteFace"),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, ops, faceRef, startSketch, mateFlushFaces, run],
  );

  const paletteActions = useMemo(
    () => resolveSelectionPalette(selectionPaletteSource, paletteSelection),
    [selectionPaletteSource, paletteSelection],
  );

  const paletteAnchor = useLastCanvasPointerRect(selFaces.length > 0);

  const paletteKind = paletteSelection?.kind;
  useEffect(() => {
    if (paletteKind) track("selection_made", { editorId: "3d-design", kind: paletteKind });
  }, [paletteKind]);

  return (
    <>
      <Ribbon tone="dense" overflow="menu">
        {/* New — start a part from a sketch, an import, or a generated model. */}
        <RibbonGroup label={t("groups.new")}>
          <button
            className={pickingSketchPlane ? "active" : undefined}
            aria-pressed={pickingSketchPlane}
            title={t("sketch.title")}
            onClick={() => setPickingSketchPlane(!pickingSketchPlane)}
          >
            <Square size={14} /> <span className="lbl">{t("sketch.button")}</span>
          </button>
          {/* Import lives on the header Import icon now (broad format support). */}
          {/* Generate — the AI model library (@commandagi/core/genmodels): splats + meshes as op-graph nodes. */}
          <OpPanel
            label={
              <>
                <Sparkles size={14} /> {t("generate.trigger")}
              </>
            }
            title={t("generate.title")}
            render={(close) => (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 210 }}>
                <button
                  onClick={() => {
                    setGenTask({ task: "image_to_splat", title: t("generate.tasks.imageToSplat") });
                    close();
                  }}
                >
                  <Sparkles size={14} /> {t("generate.tasks.imageToSplat")}
                </button>
                <button
                  onClick={() => {
                    setGenTask({ task: "mesh_to_splat", title: t("generate.tasks.meshToSplat") });
                    close();
                  }}
                >
                  <Boxes size={14} /> {t("generate.tasks.meshToSplat")}
                </button>
                <button
                  onClick={() => {
                    setGenTask({ task: "image_to_3d", title: t("generate.tasks.imageTo3d") });
                    close();
                  }}
                >
                  <Box size={14} /> {t("generate.tasks.imageTo3d")}
                </button>
                <button
                  onClick={() => {
                    setGenTask({ task: "text_to_3d", title: t("generate.tasks.textTo3d") });
                    close();
                  }}
                >
                  <Sparkle size={14} /> {t("generate.tasks.textTo3d")}
                </button>
              </div>
            )}
          />
          {genTask && (
            <ModelGenerateDialog
              open
              task={genTask.task}
              title={genTask.title}
              onClose={() => setGenTask(null)}
            />
          )}
        </RibbonGroup>

        {/* Create — give a finished sketch depth, WITHOUT re-entering it: a profile becomes a solid in object
          mode, looking at the model. With no sketch selected, the panel asks for the profile; the sketch ribbon
          has the same pair, to finish a sketch by extruding it. */}
        <RibbonGroup label={t("groups.create")}>
          <DeclaredOp id="extrude" icon={<Box size={14} />} />
          <DeclaredOp id="revolve" icon={<RotateCw size={14} />} />
        </RibbonGroup>

        {/* Modify */}
        <RibbonGroup label={t("groups.modify")}>
          <DeclaredOp id="fillet" icon={<Circle size={14} />} />
          <DeclaredOp id="chamfer" icon={<Scissors size={14} />} />
          <DeclaredOp id="sheetFlange" icon={<CornerDownRight size={14} />} />
          <DeclaredOp id="unfold" icon={<Frame size={14} />} />
          <DeclaredOp id="shell" icon={<Slice size={14} />} />
          <DeclaredOp id="offsetFaces" icon={<Move3d size={14} />} />
          <button title={ops.raw("deleteFace.description")} onClick={() => runById("deleteFace")}>
            <Eraser size={14} /> {ops("deleteFace.label")}
          </button>
          <button title={ops.raw("fullRound.description")} onClick={() => runById("fullRound")}>
            <Circle size={14} /> {ops("fullRound.label")}
          </button>
          <button title={t("modify.mateFlushTitle")} onClick={doMateFlush}>
            <Frame size={14} /> {t("modify.mateFlush")}
          </button>
          <DeclaredOp id="split" icon={<SplitSquareHorizontal size={14} />} />
          <DeclaredOp id="scale" icon={<Maximize size={14} />} />
          <DeclaredOp id="thicken" icon={<Layers size={14} />} />
          <DeclaredOp id="combine" icon={<Shapes size={14} />} />
        </RibbonGroup>

        {/* Features */}
        <RibbonGroup label={t("groups.features")}>
          <DeclaredOp id="curve" icon={<Spline size={14} />} />
          <button className={rodTool ? "active" : undefined} aria-pressed={!!rodTool} title={t("wire.title")} onClick={() => setRodTool(rodTool ? null : { material: "WIRE-22AWG-SOLID-PVC", from: null })}>
            <Cable size={14} /> {t("wire.label")}
          </button>
          <DeclaredOp id="sweep" icon={<Spline size={14} />} />
          <DeclaredOp id="loft" icon={<Layers size={14} />} />
          <DeclaredOp id="draft" icon={<TriangleRight size={14} />} />
          <DeclaredOp id="hole" icon={<CircleDashed size={14} />} />
          <DeclaredOp id="dome" icon={<Circle size={14} />} />
          <DeclaredOp id="datumPlane" icon={<SquareDashed size={14} />} />
          <DeclaredOp id="thread" icon={<Bolt size={14} />} />
          <DeclaredOp id="rib" icon={<Frame size={14} />} />
          <DeclaredOp id="coil" icon={<RotateCw size={14} />} />
          <DeclaredOp id="embossText" icon={<Type size={14} />} />
        </RibbonGroup>

        {/* Primitives sit on the shelf, one button each. */}
        <RibbonGroup label={t("groups.primitives")}>
          <DeclaredOp id="box" icon={<Box size={14} />} />
          <DeclaredOp id="cylinder" icon={<Cylinder size={14} />} />
          <DeclaredOp id="sphere" icon={<Circle size={14} />} />
          <DeclaredOp id="cone" icon={<Cone size={14} />} />
        </RibbonGroup>

        {/* Convert — general representation conversions for the selection (B-rep ↔ mesh ↔ point cloud ↔ splat). */}
        <RibbonGroup label={t("groups.convert")}>
          <OpPanel
            label={
              <>
                <Shuffle size={14} /> {t("convert.trigger")}
              </>
            }
            title={hasSelection ? t("convert.titleReady") : t("convert.titlePick")}
            render={(close) => (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 170 }}>
                <button
                  onClick={() => {
                    doConvert("mesh");
                    close();
                  }}
                >
                  <BoxIcon size={14} /> {t("convert.toMesh")}
                </button>
                <button
                  onClick={() => {
                    doConvert("points");
                    close();
                  }}
                >
                  <CircleDotIcon size={14} /> {t("convert.toPoints")}
                </button>
                <button
                  onClick={() => {
                    doConvert("splat");
                    close();
                  }}
                >
                  <Sparkle size={14} /> {t("convert.toSplat")}
                </button>
              </div>
            )}
          />
        </RibbonGroup>

        {/* Pattern. Mirror takes a picked face as its plane: Mirror with a face selected mirrors the model about it. */}
        <RibbonGroup label={t("groups.pattern")}>
          <DeclaredOp id="linearPattern" icon={<Grid3x3 size={14} />} />
          <DeclaredOp id="circularPattern" icon={<CircleDot size={14} />} />
          <DeclaredOp id="pathPattern" icon={<Spline size={14} />} />
          <DeclaredOp id="mirror" icon={<FlipHorizontal2 size={14} />} />
        </RibbonGroup>

        {trailing}
      </Ribbon>
      <SelectionPalette
        actions={paletteActions}
        anchorRect={paletteAnchor}
        onDismiss={() => useStore.getState().clearSelection()}
        editorId="3d-design"
        selectionKind={paletteSelection?.kind ?? ""}
      />
    </>
  );
}

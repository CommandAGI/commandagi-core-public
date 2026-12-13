"use client";

/**
 * A PAINTING'S TYPE, LAYER STYLES, MASKS AND CHANNELS, as the paint editor wires them: the Type tool's session and its
 * Character options, the mask that edits go to (Photoshop's targeted mask thumbnail, "Layer, Layer Mask" in the
 * title), the inspector sections a layer grows, the fx action, the Channels panel and the commands. Kept here so the
 * editor's own file only places them.
 */

import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import type { OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { encodePng, surfaceToBytes, type Surface2D } from "@commandagi/2d-core/image";
import type { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { KitIcon, OptionField, OptionsBar, type Hint, type QuickAction, type StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import { toast, toastError } from "@commandagi/appkit-ui";
import { Check } from "lucide-react";
import { addLayer, docParams, patchLayer, removeLayer, stackLayers } from "../document";
import { renderDocument, resolveLayerSurface } from "../plan";
import { addBrushMask, addMaskStroke, baseOf, deleteMask, invertMask, maskEnabled, maskTop, setMaskEnabled } from "../masks";
import type { StrokeParams } from "../brush";
import { TEXT_NODE, typeParams, type TypeLayerParams } from "../type/text";
import { DEFAULT_FAMILY, loadTypeFaces } from "../type/fonts";
import { STYLE_TYPES, type LayerStyle, type LayerStyleType } from "../fx/styles";
import type { PaintStore } from "../ui/store";
import { useTranslations } from "../layer-messages";
import { useTranslations as usePaintWords } from "../messages";
import type { StackOps } from "./LayersDock";
import type { View } from "./Stage";
import type { Character, TypeSession } from "./TypeOverlay";
import { CharacterFields, CharacterSection, MaskSection, StyleSections, withStyle } from "./LayerExtras";
import { ChannelsPanel, COLOR_CHANNELS, viewChannels, type Channel } from "./ChannelsPanel";

/** The longest edge a preview composites at (the paint editor's). */
const PREVIEW_MAX = 1600;

/** The stack calls a painting's masks need (the layers dock's mask action and thumbnails). */
export const LAYER_EXTRA_OPS: Pick<StackOps, "addMask" | "removeMask" | "maskOf"> = {
  addMask: (g, slot) => addBrushMask(g, slot).graph,
  removeMask: (g, slot) => deleteMask(g, slot),
  maskOf: (g, slot) => {
    const top = maskTop(g, slot);
    return top ? { top, enabled: maskEnabled(g, slot) } : null;
  },
};

type Rgb = readonly [number, number, number];

export function useLayerExtras({
  doc,
  store,
  selected,
  setSelected,
  tool,
  view,
  setRightTab,
  canvasRef,
  writeSibling,
}: {
  doc: { canEdit: boolean; codeStem: string; rasters: MutableRefObject<Record<string, Surface2D>>; pixelsFrom: MutableRefObject<Record<string, string>>; bumpRasters: () => void };
  store: PaintStore;
  selected: string | null;
  setSelected: (id: string | null) => void;
  tool: string;
  view: View;
  fg: Rgb;
  bg: Rgb;
  setRightTab: (tab: string) => void;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  renderCache: MutableRefObject<DocumentRenderCache>;
  writeSibling?: (name: string, data: Blob | Uint8Array | string, mime?: string) => Promise<unknown>;
}) {
  const t = useTranslations("editors.paintLayer");
  const tp = usePaintWords("editors.paint.editor");
  const { canEdit } = doc;
  const graph = store.graph;

  // ── The faces: fetched once; the picture is drawn again when they arrive (boxes until then). ──
  const [redraw, setRedraw] = useState(0);
  useEffect(() => {
    const base = typeof process !== "undefined" ? (process.env.NEXT_PUBLIC_EDITOR_WASM_BASE as string | undefined) : undefined;
    if (!base) return;
    loadTypeFaces(base).then(() => setRedraw((n) => n + 1), (e) => toastError(e instanceof Error ? e.message : String(e)));
  }, []);

  // ── Type ──
  const [character, setCharacter] = useState<Character>({ font: DEFAULT_FAMILY, weight: 700, size: 96, color: [0, 0, 0, 1], align: "left" });
  const [session, setSession] = useState<TypeSession | null>(null);
  const selectedNode = selected ? graph.nodes[selected] : undefined;
  const base = selected ? baseOf(graph, selected) : undefined;
  const typeLayer = base?.type === TEXT_NODE ? base : undefined;
  // The options bar shows the selected type layer's Character, else what a new one gets.
  const shownCharacter: Character = typeLayer ? typeParams(typeLayer) : character;
  const setCharacterOf = (patch: Partial<TypeLayerParams>, key = "character") => {
    setCharacter((c) => ({ ...c, ...patch }) as Character);
    if (typeLayer && canEdit) store.mutate((g) => patchLayer(g, typeLayer.id, patch as Record<string, unknown>), { coalesce: `${key}-${typeLayer.id}` });
  };
  /** End the typing session: a layer left without words goes (in the session's own history step). */
  const commitType = () => {
    if (!session) return;
    const n = store.ref.current.nodes[session.id];
    if (n && !typeParams(n).text.trim()) {
      store.mutate((g) => removeLayer(g, session.id), { coalesce: session.key });
      selectLayer(null);
    }
    setSession(null);
  };
  const typeOptions = (
    <OptionsBar label={tp("toolOptions")}>
      <CharacterFields value={shownCharacter} onChange={(patch) => setCharacterOf(patch)} inline={(label, field) => <OptionField key={label} label={label}>{field}</OptionField>} />
      {session && (
        <>
          <span className="flex-1" />
          <button type="button" aria-label={t("commitType")} title={`${t("commitType")} (Esc)`} onClick={commitType} className="text-text-soft hover:bg-panel-3 hover:text-text grid h-6 w-6 place-items-center rounded-sm">
            <Check size={13} />
          </button>
        </>
      )}
    </OptionsBar>
  );

  // ── Masks: which layer's mask edits go to ──
  const [maskTarget, setMaskTarget] = useState<string | null>(null);
  useEffect(() => {
    if (maskTarget && (maskTarget !== selected || !maskTop(graph, maskTarget))) setMaskTarget(null);
  }, [graph, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectLayer = (id: string | null) => {
    setSelected(id);
    setMaskTarget(null);
  };
  const onMaskClick = (slot: string, shift: boolean) => {
    if (shift) {
      if (canEdit) store.mutate((g) => setMaskEnabled(g, slot, !maskEnabled(g, slot)));
      return;
    }
    setSelected(slot);
    setMaskTarget(slot);
  };
  const previewScale = (g: OpGraph) => {
    const d = docParams(g);
    return Math.min(1, PREVIEW_MAX / Math.max(1, d.width, d.height));
  };
  const frame = useRef(0);
  /** The picture with a mask stroke being dragged: the layer is seen through the mask as it will be. */
  const previewMaskStroke = (stroke: StrokeParams) => {
    const slot = maskTarget;
    if (!slot) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const g = addMaskStroke(store.ref.current, slot, stroke).graph;
      const buf = renderDocument(g, doc.rasters.current, { scale: previewScale(g) });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width, height } = buf.descriptor.extent;
      const bytes = surfaceToBytes(buf);
      viewChannels(bytes, shownRef.current);
      canvas.getContext("2d")?.putImageData(new ImageData(bytes, width, height), 0, 0);
    });
  };
  const commitMaskStroke = (slot: string, stroke: StrokeParams) => {
    cancelAnimationFrame(frame.current);
    store.mutate((g) => addMaskStroke(g, slot, stroke).graph);
  };
  /** Apply the mask: the layer's pixels times the mask, written as the layer's image file; the strokes and the mask go. */
  const applyMask = async (slot: string) => {
    if (!writeSibling) return toast(tp("error.placeNeedsHost"));
    try {
      const g = store.ref.current;
      const top = maskTop(g, slot);
      const b = baseOf(g, slot);
      if (!top || !b) return;
      const own = resolveLayerSurface(g, doc.rasters.current, slot);
      const m = resolveLayerSurface(g, doc.rasters.current, top);
      const px = own.data as Float32Array, mk = m.data as Float32Array;
      for (let i = 0; i < px.length; i += 4) px[i + 3] = px[i + 3]! * (0.2126 * mk[i]! + 0.7152 * mk[i + 1]! + 0.0722 * mk[i + 2]!) * mk[i + 3]!;
      const index = stackLayers(g).indexOf(slot);
      const common = literals(g.nodes[slot]) as Record<string, unknown>;
      const { width, height } = own.descriptor.extent;
      let id = "";
      const next = (() => {
        const removed = removeLayer(g, slot);
        const r = addLayer(removed, { name: String(common.name ?? "Layer"), x: 0, y: 0, width, height }, undefined, index);
        id = r.id;
        return r.graph;
      })();
      const file = `${doc.codeStem}.assets/${id}.png`;
      await writeSibling(file, encodePng(own), "image/png");
      doc.rasters.current[id] = own;
      doc.pixelsFrom.current[id] = file;
      const fx = (literals(b) as { fx?: unknown }).fx;
      store.mutate(() => {
        const n = next.nodes[id]!;
        const keep = Object.fromEntries(["visible", "opacity", "blend", "clip", "locked"].filter((k) => common[k] !== undefined).map((k) => [k, common[k]]));
        return { ...next, nodes: { ...next.nodes, [id]: { ...n, inputs: { ...n.inputs, ...keep, ...(fx ? { fx } : {}), __asset: { kind: "file", $file: file, mime: "image/png" } } } } };
      });
      doc.bumpRasters();
      selectLayer(id);
    } catch (e) {
      toastError(t("applyFailed", { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  // ── Layer styles ──
  const styled = base && (base.type === "paint.layer" || base.type === TEXT_NODE) ? base : undefined;
  const fx = ((styled && (literals(styled) as { fx?: LayerStyle[] }).fx) || []).filter((s) => (STYLE_TYPES as readonly string[]).includes(s?.type));
  const setFx = (next: LayerStyle[], key: string) => {
    if (!styled || !canEdit) return;
    store.mutate((g) => patchLayer(g, styled.id, { fx: next.length ? next : undefined }), { coalesce: `${key}-${styled.id}` });
  };
  const addStyle = (type: LayerStyleType) => {
    if (!styled) return;
    setFx(withStyle(fx, type), `fx-add-${Date.now()}`);
  };

  const hasMask = !!selected && !!maskTop(graph, selected);
  const extra: ReactNode = selected ? (
    <>
      {typeLayer && <CharacterSection params={typeParams(typeLayer)} canEdit={canEdit} onChange={(patch, key) => setCharacterOf(patch, key)} />}
      {fx.length > 0 && <StyleSections fx={fx} canEdit={canEdit} onChange={setFx} />}
      {hasMask && canEdit && (
        <MaskSection
          enabled={maskEnabled(graph, selected)}
          onEnabled={(on) => store.mutate((g) => setMaskEnabled(g, selected, on))}
          onInvert={() => store.mutate((g) => invertMask(g, selected))}
          {...(baseOf(graph, selected)?.type === "paint.layer" ? { onApply: () => void applyMask(selected) } : {})}
          onDelete={() => (store.mutate((g) => deleteMask(g, selected)), setMaskTarget(null))}
        />
      )}
    </>
  ) : null;
  const extraActions: QuickAction[] = canEdit
    ? [{ id: "fx", label: t("addStyle"), icon: <KitIcon.Fx size={15} />, disabled: !styled, run: () => {}, items: STYLE_TYPES.map((s) => ({ id: s, label: t(`styles.${s}`), run: () => addStyle(s) })) }]
    : [];

  // ── Channels (view only) ──
  const [shown, setShown] = useState<Set<Channel>>(() => new Set(COLOR_CHANNELS));
  const shownRef = useRef<Set<Channel>>(shown);
  shownRef.current = shown;
  const [drawnTick, setDrawnTick] = useState(0);
  const drawn = useMemo(() => () => setDrawnTick((n) => n + 1), []);
  const channelsPanel = <ChannelsPanel source={canvasRef.current} tick={drawnTick} shown={shown} onChange={(next) => (setShown(next), setRedraw((n) => n + 1))} />;

  const pw = usePaintWords("editors.paint.editor");
  const hints: Hint[] | null =
    tool === "type"
      ? session
        ? [{ keys: t("keys.escape"), text: t("hints.commit") }, { keys: t("keys.modEnter"), text: t("hints.commit") }]
        : [{ keys: pw("keys.click"), text: t("hints.pointText") }, { keys: pw("keys.drag"), text: t("hints.boxText") }]
      : maskTarget && (tool === "brush" || tool === "eraser" || tool === "smudge")
        ? [{ keys: pw("keys.drag"), text: t("hints.maskPaint") }, { keys: "[ ]", text: pw("hints.size") }]
        : null;

  const commands = (group: { layer: string; view: string }): StudioCommand[] => [
    { id: "layer.mask", label: t("addMask"), group: group.layer, enabled: canEdit && !!selected && !hasMask, run: () => selected && store.mutate((g) => addBrushMask(g, selected).graph) },
    { id: "layer.mask.invert", label: `${t("mask")}: ${t("invertMask")}`, group: group.layer, enabled: canEdit && hasMask, run: () => selected && store.mutate((g) => invertMask(g, selected)) },
    { id: "layer.mask.delete", label: t("deleteMask"), group: group.layer, enabled: canEdit && hasMask, run: () => selected && store.mutate((g) => deleteMask(g, selected)) },
    ...STYLE_TYPES.map((s) => ({ id: `layer.style.${s}`, label: `${t("layerStyle")}: ${t(`styles.${s}`)}`, group: group.layer, keywords: "fx effect", enabled: canEdit && !!styled, run: () => addStyle(s) })),
    { id: "panel.channels", label: t("channels"), group: group.view, run: () => setRightTab("channels") },
  ];

  const headerExtra = maskTarget && selectedNode ? (
    <span className="text-muted truncate text-[11.5px]" data-target-title="">
      ({t("maskTitle", { layer: String(literals(selectedNode).name ?? "") })})
    </span>
  ) : undefined;

  return {
    t,
    redraw,
    typeOptions,
    typeOverlay: { store, character, placeholder: t("placeholder"), session, onSession: setSession, onSelect: selectLayer, onCommit: commitType },
    maskTarget,
    selectLayer,
    previewMaskStroke,
    commitMaskStroke,
    dockProps: { extra, extraActions, mask: { targeted: maskTarget, onClick: onMaskClick } },
    channelsPanel,
    shownRef,
    drawn,
    hints,
    commands,
    headerExtra,
    view,
  };
}

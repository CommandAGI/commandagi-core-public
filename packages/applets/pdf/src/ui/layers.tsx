"use client";
/**
 * THE LAYERS PANEL (optional content), the kit's layer list: the eye shows or hides a layer in this view only; the
 * lock, a rename (double-click or F2) and the foot's actions change the file: shown when the file opens, and Merge
 * layers and Delete layer, which open their op panels on the layer picked here (declarations.ts). The rows are in the
 * file's panel order (/Order); dragging a row writes that order when it is a plain list (a tree of headings and
 * nested layers is not moved here: `setLayerOrder` writes it). A `.pdf.tsx` says no layers, so there it is a view.
 */
import { useEffect, useState } from "react";
import { LayerList, type LayerItem } from "@commandagi/appkit-ui/studio/creative";
import { layerInfo, layerOrder, lockLayer, renameLayer, setLayerDefault, setLayerOrder, type LayerInfo, type LayerOrderItem } from "../layers.ts";
import { Icon } from "./icons.tsx";
import { Empty } from "./panels.tsx";
import { useTranslations } from "../messages";
import type { AppCtx } from "./app.ts";

export function LayersPanel({ ctx, visible, onVisible }: { ctx: AppCtx; visible: Record<string, boolean>; onVisible: (id: string, on: boolean) => void }) {
  const { info, pdf, doc } = ctx;
  const t = useTranslations("editors.pdf.pdfApp");
  const [details, setDetails] = useState<LayerInfo[]>([]);
  const [order, setOrder] = useState<LayerOrderItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (!pdf) return;
    let alive = true;
    void layerInfo(pdf).then((d) => alive && setDetails(d), () => alive && setDetails([]));
    void layerOrder(pdf).then((o) => alive && setOrder(o), () => alive && setOrder([]));
    return () => {
      alive = false;
    };
  }, [pdf]);
  if (!info.layers.length) return <Empty title={t("layers.emptyTitle")} text={t("layers.emptyText")} />;
  const editable = !doc.isCode && (!info.rights?.encrypted || info.rights.owner || info.rights.permissions.modifying);
  const of = (id: string) => details.find((d) => d.id === id);
  const rank = (id: string) => {
    const i = details.findIndex((d) => d.id === id);
    return i < 0 ? details.length : i;
  };
  const rows = [...info.layers].sort((a, b) => rank(a.id) - rank(b.id));
  // A plain list (no headings, no nested layers) naming every layer: a drag writes it.
  const flat = order.length === info.layers.length && order.every((o) => "layer" in o && !o.children?.length);
  const items: LayerItem[] = rows.map((l) => ({
    id: l.id,
    name: l.name,
    kind: "layer",
    ...(of(l.id) && !of(l.id)!.on ? { kindLabel: t("layers.offWhenOpened") } : {}),
    visible: visible[l.id] ?? l.visible,
    locked: !!of(l.id)?.locked,
  }));
  const pickedId = selected[0] && info.layers.some((l) => l.id === selected[0]) ? selected[0] : null;
  const picked = pickedId ? info.layers.find((l) => l.id === pickedId)! : null;
  const change = (label: string, op: Parameters<typeof doc.apply>[1]) => void ctx.run(label, () => doc.apply(label, op));
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="layers">
      <LayerList
        label={t("panels.layers")}
        layers={items}
        selected={pickedId ? [pickedId] : []}
        onSelect={setSelected}
        onVisibleChange={onVisible}
        {...(editable
          ? {
              onLockedChange: (id: string, locked: boolean) => change(locked ? t("layers.lock") : t("layers.unlock"), (p) => lockLayer(p, id, locked)),
              onRename: (id: string, name: string) => change(t("layers.rename"), (p) => renameLayer(p, id, name)),
              ...(flat
                ? {
                    onMove: (id: string, index: number) => {
                      const next = rows.map((l) => l.id).filter((x) => x !== id);
                      next.splice(index, 0, id);
                      change(t("layers.move"), (p) => setLayerOrder(p, next.map((layer) => ({ layer }))));
                    },
                  }
                : {}),
              actions: picked
                ? [
                    { id: "default", label: of(picked.id)?.on === false ? t("layers.showWhenOpened") : t("layers.hideWhenOpened"), icon: <Icon name={of(picked.id)?.on === false ? "eye" : "eyeOff"} size={13} />, run: () => change(t("layers.whenOpened"), (p) => setLayerDefault(p, picked.id, of(picked.id)?.on === false)) },
                    ...(info.layers.length > 1 ? [{ id: "merge", label: ctx.label("mergeLayer"), icon: <Icon name="combine" size={13} />, run: () => ctx.operate("mergeLayer", { layer: picked.id, into: info.layers.find((l) => l.id !== picked.id)!.id }) }] : []),
                    { id: "delete", label: ctx.label("deleteLayer"), icon: <Icon name="trash" size={13} />, run: () => ctx.operate("deleteLayer", { layer: picked.id }) },
                  ]
                : [],
            }
          : {})}
      />
      <p className="text-muted px-3 py-2 text-[11px] leading-relaxed">{t("layers.note")}</p>
    </div>
  );
}

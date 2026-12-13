"use client";
import { useEffect, useRef } from "react";
import { AddIcon, Icons, cn } from "@commandagi/ui";
import { IconAction } from "@commandagi/appkit-ui/studio/creative";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { InstanceResolver } from "@commandagi/document/graph";
import type { RasterValue, DrawPage, DrawEvalCtx } from "@commandagi/app-draw/graph";
import { paintPageInto } from "../render.js";
import { useTranslations } from "../../messages.js";

/** The slides page rail: thumbnail per page + add/duplicate/reorder/delete + a Present trigger. Each
 *  thumbnail re-evaluates its page (composite node) through the shared renderer so it matches the canvas. */
export function PagesPanel({
  graph,
  pages,
  rasters,
  resolver,
  activeCompositeId,
  tick,
  onSelect,
  onAdd,
  onDuplicate,
  onDelete,
  onMove,
}: {
  graph: OpGraph;
  pages: DrawPage[];
  rasters: Record<string, RasterValue>;
  /** Host-prepped live-instance resolver, so page thumbnails render `draw.instance` nodes like the canvas. */
  resolver?: InstanceResolver<DrawEvalCtx>;
  activeCompositeId: string;
  tick: number;
  onSelect: (compositeId: string) => void;
  onAdd: () => void;
  onDuplicate: (pageId: string) => void;
  onDelete: (pageId: string) => void;
  onMove: (pageId: string, dir: -1 | 1) => void;
}) {
  const t = useTranslations("editors.draw.pagesPanel");
  return (
    <div className="cagi-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* The dock's title names the panel; its one action sits at the end of the row above the list. */}
      <div className="flex h-8 shrink-0 items-center justify-end px-[calc(var(--rdock-inset,14px)-4px)]">
        <IconAction label={t("addPage")} onClick={onAdd} data-add-page="">
          <AddIcon glyph={Icons.Square} size={14} />
        </IconAction>
      </div>
      <div className="flex flex-col gap-1.5 px-[var(--rdock-inset,14px)] pb-3">
        {pages.map((p, i) => (
          <div
            key={p.id}
            onClick={() => onSelect(p.compositeId)}
            className={cn(
              "group rounded-sm border p-1.5 transition",
              p.compositeId === activeCompositeId ? "border-accent bg-panel-2" : "border-line hover:border-line-strong",
            )}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-muted w-5 shrink-0 text-center text-[11px] font-medium tabular-nums">{i + 1}</span>
              <Thumb graph={graph} page={p} rasters={rasters} resolver={resolver} tick={tick} />
              <span className="text-text min-w-0 flex-1 truncate text-[12px]">{p.name}</span>
            </div>
            <div className="mt-1 flex items-center justify-end gap-0.5 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
              <IconAction label={t("moveUp")} disabled={i === 0} onClick={() => onMove(p.id, -1)}>
                <Icons.ArrowUp className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction label={t("moveDown")} disabled={i === pages.length - 1} onClick={() => onMove(p.id, 1)}>
                <Icons.ArrowUp className="h-3.5 w-3.5 rotate-180" />
              </IconAction>
              <IconAction label={t("duplicate")} onClick={() => onDuplicate(p.id)}>
                <Icons.Copy className="h-3.5 w-3.5" />
              </IconAction>
              <IconAction label={t("delete")} tone="danger" disabled={pages.length <= 1} onClick={() => onDelete(p.id)}>
                <Icons.Trash className="h-3.5 w-3.5" />
              </IconAction>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Thumb({
  graph,
  page,
  rasters,
  resolver,
  tick,
}: {
  graph: OpGraph;
  page: DrawPage;
  rasters: Record<string, RasterValue>;
  resolver?: InstanceResolver<DrawEvalCtx>;
  tick: number;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const W = 96;
    const scale = W / page.width;
    c.width = W;
    c.height = Math.max(1, Math.round(page.height * scale));
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.scale(scale, scale);
    paintPageInto(ctx, graph, page.compositeId, rasters, resolver);
    ctx.restore();
  }, [graph, page, rasters, resolver, tick]);
  return (
    <canvas
      ref={ref}
      className="ring-line h-9 w-16 shrink-0 rounded-md object-cover ring-1"
      style={{ imageRendering: "auto" }}
    />
  );
}

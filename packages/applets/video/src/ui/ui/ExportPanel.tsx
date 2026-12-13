"use client";
import React, { useMemo, useRef, useState } from "react";
import { OpPanel } from "@commandagi/appkit-ui";
import { OperationPanelBody } from "@commandagi/appkit-ui/operations";
import { useEditorStore } from "../state/store";
import { Exporter, type ExportFormat } from "../engine/exporter";
import { projectDuration } from "../../project";
import { graphToProject } from "../../graph";
import { applyArtboard, artboardOf } from "../../artboards";
import { renderBitrate, renderSpan } from "../../render-plan";
import { renderPick, videoOperation, type VideoOperationContext } from "../../operations";
import type { RenderOptions } from "../../operation-options";
import { toast } from "./toast";
import { useTranslations } from "../../messages";

const MIME: Record<ExportFormat, string> = { mp4: "video/mp4", webm: "video/webm", gif: "image/gif" };
const RENDER = videoOperation("render")!;

/**
 * Export, the `render` operation's op panel (operations.ts): its form is the declaration's. Apply renders the video
 * in the browser with the exact exporter (WebCodecs, gifenc) and writes the file beside the video (`cut.vid.tsx` →
 * `cut.mp4`). The header's Export button, the More menu and the palette open it.
 */
export function ExportPanel({
  open,
  onOpenChange,
  root,
  fileName,
  onExport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The editor's `data-op-root`: the panel and its dock live there. */
  root: () => HTMLElement | null;
  fileName: string;
  onExport: (data: Blob, name: string, contentType?: string) => Promise<void>;
}): React.ReactElement | null {
  const t = useTranslations("editors.video");
  const store = useEditorStore();
  const [progress, setProgress] = useState<{ value: number; phase: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  // The artboard field is a menu of the video's artboards; left out, the frame the monitor shows.
  const pick = useMemo(
    () => renderPick(() => store.getState().project.artboards, (a) => t("export.artboardOf", { name: a.name, width: a.width, height: a.height }), t("export.artboardShown")),
    [store, t],
  );

  const ctx = useMemo<VideoOperationContext>(() => {
    const marks = () => {
      const { rangeIn, rangeOut } = store.getState();
      return rangeIn != null && rangeOut != null && rangeOut > rangeIn ? { start: rangeIn, end: rangeOut } : null;
    };
    return {
      marks,
      render: async (p: RenderOptions) => {
        const s = store.getState();
        // The artboard the form names, else the one the monitor shows (s.project is the video as it shows it).
        const artboard = p.artboard || s.activeArtboard;
        const own = graphToProject(s.graph).project;
        if (artboard && !artboardOf(own, artboard)) throw new Error(t("export.noArtboard", { name: artboard }));
        const project = artboard === s.activeArtboard ? s.project : applyArtboard(own, artboard);
        const duration = projectDuration(project);
        if (duration <= 0) throw new Error(t("export.empty"));
        let span: { start: number; end: number };
        try {
          span = renderSpan(duration, p.start, p.end);
        } catch {
          throw new Error(t("export.emptyPart"));
        }
        const { width, height, fps } = project.settings;
        const ac = new AbortController();
        abort.current = ac;
        setProgress({ value: 0, phase: "" });
        try {
          // The op-graph and the nested-composition resolver: precomp clips export their nested frames, as the preview
          // draws them.
          const exporter = new Exporter(project, s.assets, {
            graph: s.graph,
            instanceResolver: s.instanceResolver,
            resolverVersion: s.resolverVersion,
            renderableResolver: s.renderableResolver,
          });
          const blob = await exporter.run({
            fps,
            bitrate: renderBitrate(width, height, fps, p.quality),
            format: p.format,
            ...span,
            signal: ac.signal,
            onProgress: (value, phase) => setProgress({ value, phase }),
          });
          const base = fileName.replace(/\.vid\.tsx$/, "").replace(/\.[^.]+$/, "").replace(/[\\/]+/g, "_") || "export";
          // The artboard drawn joins the file's name.
          const stem = artboard ? `${base}-${artboard.replace(/[\\/:*?"<>|\s]+/g, "_")}` : base;
          await onExport(blob, `${stem}.${p.format}`, MIME[p.format]);
          for (const note of exporter.notes) toast.info(note);
          toast.ok(t("export.complete", { format: p.format.toUpperCase() }));
        } catch (e) {
          throw (e as Error).name === "AbortError" ? new Error(t("export.cancelled")) : e;
        } finally {
          abort.current = null;
          setProgress(null);
        }
      },
    };
  }, [store, t, fileName, onExport]);

  return (
    <OpPanel
      id={RENDER.id}
      label={t("operations.render.label")}
      button={false}
      root={root}
      open={open}
      onOpenChange={(next) => {
        // Closing the panel stops an export that is running.
        if (!next) abort.current?.abort();
        onOpenChange(next);
      }}
      render={(close) => (
        <>
          <OperationPanelBody op={RENDER} ctx={ctx} pick={pick} onDone={close} />
          {progress && (
            <div data-export-progress="" className="flex flex-col gap-1 pt-1">
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${Math.round(progress.value * 100)}%` }} />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span>{t("export.progress", { phase: progress.phase, percent: Math.round(progress.value * 100) })}</span>
                <button type="button" onClick={() => abort.current?.abort()}>
                  {t("export.cancel")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    />
  );
}
